import { Buffer } from "node:buffer";
import process from "node:process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  CloudFormationClient,
  DescribeStacksCommand,
} from "@aws-sdk/client-cloudformation";
import {
  AgentRegistryControlClient,
  GetRegistryRecordCommand,
  ListRegistryRecordsCommand,
  ListTagsForResourceCommand,
  TagResourceCommand,
} from "@aws-sdk/client-agent-registry-control";
import {
  GetBucketVersioningCommand,
  GetPublicAccessBlockCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { AssumeRoleCommand, STSClient } from "@aws-sdk/client-sts";

import {
  bindPortfolioAsset,
  preparePortfolio,
  RegistryCurator,
  RegistryPublisher,
  serializeRegistryRecord,
  stableAssetId,
} from "../packages/core/dist/index.js";

function option(name, fallback) {
  const prefix = `--${name}=`;
  const value = process.argv.slice(2).find((entry) => entry.startsWith(prefix));
  return value?.slice(prefix.length) ?? fallback;
}

function hasFlag(name) {
  return process.argv.slice(2).includes(`--${name}`);
}

function required(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing required value ${label}.`);
  }
  return value;
}

function stackOutputs(stack) {
  return Object.fromEntries(
    (stack.Outputs ?? []).map((output) => [
      required(output.OutputKey, "CloudFormation output key"),
      required(output.OutputValue, "CloudFormation output value"),
    ]),
  );
}

export function assertPrivateVersionedArtifactStorage({
  versioningStatus,
  publicAccessBlock,
}) {
  if (
    versioningStatus !== "Enabled" ||
    ![
      "BlockPublicAcls",
      "IgnorePublicAcls",
      "BlockPublicPolicy",
      "RestrictPublicBuckets",
    ].every((key) => publicAccessBlock?.[key] === true)
  ) {
    throw new Error(
      "Partner artifacts require versioning and all four public-access blocks before upload.",
    );
  }
}

async function assumeRole(sts, roleArn, sessionName) {
  const response = await sts.send(
    new AssumeRoleCommand({
      RoleArn: roleArn,
      RoleSessionName: sessionName,
      DurationSeconds: 3_600,
    }),
  );
  const credentials = response.Credentials;
  if (
    credentials?.AccessKeyId === undefined ||
    credentials.SecretAccessKey === undefined ||
    credentials.SessionToken === undefined
  ) {
    throw new Error(
      `AssumeRole did not return credentials for ${sessionName}.`,
    );
  }
  return {
    accessKeyId: credentials.AccessKeyId,
    secretAccessKey: credentials.SecretAccessKey,
    sessionToken: credentials.SessionToken,
    expiration: credentials.Expiration,
  };
}

async function findRecord(client, registryId, name) {
  let nextToken;
  const matches = [];
  do {
    const response = await client.send(
      new ListRegistryRecordsCommand({
        registryId,
        nextToken,
        filters: [{ name: "name", values: [name] }],
      }),
    );
    matches.push(
      ...(response.registryRecords ?? []).filter(
        (record) => record.name === name,
      ),
    );
    nextToken = response.nextToken;
  } while (nextToken !== undefined);

  if (matches.length > 1) {
    throw new Error(`Registry returned multiple records named ${name}.`);
  }
  return matches[0];
}

function artifactKey(prepared, prefix) {
  return [
    prefix.replace(/\/$/, ""),
    prepared.template.kind.toLowerCase(),
    prepared.template.name,
    prepared.template.version,
    "bundle.json",
  ].join("/");
}

async function verifyExisting(
  client,
  prepared,
  existing,
  bucket,
  artifactPrefix,
) {
  const recordArn = required(existing.recordArn, "recordArn");
  const recordId = required(existing.recordId, "recordId");
  const tags = (
    await client.send(
      new ListTagsForResourceCommand({ resourceArn: recordArn }),
    )
  ).tags;
  if (tags?.["shape:artifact-sha256"] !== prepared.digest) {
    throw new Error(
      `${prepared.assetRef} already exists with different artifact bytes. Bump the semantic version instead of mutating an exact version.`,
    );
  }
  if (existing.recordVersion !== prepared.template.version) {
    throw new Error(
      `${prepared.assetRef} conflicts with Registry version ${existing.recordVersion}.`,
    );
  }
  const expectedLocationTags = {
    "shape:artifact-bucket": bucket,
    "shape:artifact-key": artifactKey(prepared, artifactPrefix),
  };
  for (const [key, value] of Object.entries(expectedLocationTags)) {
    const observed = tags?.[key];
    if (observed !== undefined && observed !== value) {
      throw new Error(
        `${prepared.assetRef} already exists with a different ${key} value.`,
      );
    }
  }
  const missingLocationTags = Object.fromEntries(
    Object.entries(expectedLocationTags).filter(
      ([key]) => tags?.[key] === undefined,
    ),
  );
  if (Object.keys(missingLocationTags).length > 0) {
    await client.send(
      new TagResourceCommand({
        resourceArn: recordArn,
        tags: missingLocationTags,
      }),
    );
  }
  return {
    recordArn,
    recordId,
    status: required(existing.status, "status"),
  };
}

async function waitForDraft(publisher, registryId, recordId, status) {
  if (status === "DRAFT") return;
  if (status === "CREATING" || status === "UPDATING") {
    await publisher.waitForStatus(registryId, recordId, ["DRAFT"], {});
    return;
  }
  if (
    status === "PENDING_APPROVAL" ||
    status === "APPROVED" ||
    status === "REJECTED" ||
    status === "DEPRECATED"
  ) {
    return;
  }
  throw new Error(`Unexpected Registry status ${status}.`);
}

export async function seedAsset({
  prepared,
  registryId,
  bucket,
  publisherClient,
  curatorClient,
  s3,
  approve,
  artifactPrefix,
}) {
  if (approve && !curatorClient)
    throw new Error("Starter approval requires explicit curator authority.");
  const name = stableAssetId(prepared.template);
  const existing = await findRecord(publisherClient, registryId, name);
  const publisher = new RegistryPublisher(publisherClient);
  const curator = approve ? new RegistryCurator(curatorClient) : undefined;

  let record;
  if (existing !== undefined) {
    record = await verifyExisting(
      publisherClient,
      prepared,
      existing,
      bucket,
      artifactPrefix,
    );
  } else {
    const key = artifactKey(prepared, artifactPrefix);
    const upload = await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: prepared.bytes,
        ContentType: "application/vnd.project-shape.artifact-bundle+json",
        ChecksumAlgorithm: "SHA256",
        Metadata: {
          "shape-asset-ref": prepared.assetRef,
          "shape-artifact-sha256": prepared.digest.slice("sha256:".length),
        },
      }),
    );
    const versionId = required(upload.VersionId, "S3 VersionId");
    const asset = bindPortfolioAsset(prepared, {
      bucket,
      key,
      versionId,
    });
    const serialized = serializeRegistryRecord(
      asset,
      prepared.nativeDescriptor,
    );
    const created = await publisher.create(registryId, serialized);
    record = {
      recordArn: created.recordArn,
      recordId: created.recordId,
      status: created.status,
    };
  }

  await waitForDraft(publisher, registryId, record.recordId, record.status);
  const current = await publisherClient.send(
    new GetRegistryRecordCommand({
      registryId,
      recordId: record.recordId,
    }),
  );
  let status = required(current.status, "record status");
  if (status === "DRAFT") {
    const submitted = await publisher.submit(registryId, record.recordId);
    status = submitted.status;
  }
  if (status === "PENDING_APPROVAL" && approve) {
    const approved = await curator.approve(
      registryId,
      record.recordId,
      "Project SHAPE M5 reusable P2P asset portfolio validation completed.",
    );
    status = approved.status;
  }
  if (approve) {
    const result = await curator.waitForStatus(
      registryId,
      record.recordId,
      ["APPROVED"],
      {},
    );
    status = result.status;
  }
  return { assetRef: prepared.assetRef, status };
}

async function main() {
  const region = option("region", process.env.AWS_REGION ?? "us-west-2");
  const stackName = option("stack-name", "ShapePartnerPortfolio");
  const portfolioPath = resolve(
    option("portfolio", "assets/p2p/portfolio.json"),
  );
  const approve = hasFlag("approve");
  const artifactPrefix = option("artifact-prefix", "artifacts/p2p/");
  if (!/^artifacts\/(?:[A-Za-z0-9][A-Za-z0-9_-]*\/)+$/.test(artifactPrefix)) {
    throw new Error(
      "Choose a recipient-approved artifacts/ prefix ending in /.",
    );
  }

  const prepared = await preparePortfolio(portfolioPath);
  if (hasFlag("dry-run")) {
    for (const asset of prepared) {
      console.log(`${asset.assetRef} ${asset.digest}`);
    }
    return;
  }

  const cloudFormation = new CloudFormationClient({ region });
  const response = await cloudFormation.send(
    new DescribeStacksCommand({ StackName: stackName }),
  );
  const stack = response.Stacks?.[0];
  if (stack === undefined) {
    throw new Error(`CloudFormation stack ${stackName} was not found.`);
  }
  const outputs = stackOutputs(stack);
  const registryId = required(outputs.RegistryId, "RegistryId");
  const bucket = required(outputs.ArtifactBucketName, "ArtifactBucketName");
  const ownerS3 = new S3Client({ region });
  const [versioning, access] = await Promise.all([
    ownerS3.send(new GetBucketVersioningCommand({ Bucket: bucket })),
    ownerS3.send(new GetPublicAccessBlockCommand({ Bucket: bucket })),
  ]);
  assertPrivateVersionedArtifactStorage({
    versioningStatus: versioning.Status,
    publicAccessBlock: access.PublicAccessBlockConfiguration,
  });
  const publisherRoleArn = required(
    outputs.PublisherRoleArn,
    "PublisherRoleArn",
  );
  const sts = new STSClient({ region });
  const publisherCredentials = await assumeRole(
    sts,
    publisherRoleArn,
    "shape-p2p-publisher",
  );
  const publisherClient = new AgentRegistryControlClient({
    region,
    credentials: publisherCredentials,
  });
  const curatorClient = approve
    ? new AgentRegistryControlClient({
        region,
        credentials: await assumeRole(
          sts,
          required(outputs.CuratorRoleArn, "CuratorRoleArn"),
          "shape-p2p-curator",
        ),
      })
    : undefined;
  const s3 = new S3Client({ region, credentials: publisherCredentials });

  for (const asset of prepared) {
    const result = await seedAsset({
      prepared: asset,
      registryId,
      bucket,
      publisherClient,
      curatorClient,
      s3,
      approve,
      artifactPrefix,
    });
    console.log(`${result.assetRef} ${result.status}`);
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
  });
}
