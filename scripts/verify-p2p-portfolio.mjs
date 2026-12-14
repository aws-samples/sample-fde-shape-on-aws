import process from "node:process";
import { resolve } from "node:path";

import {
  AgentRegistryClient,
  BatchGetDiscoverableRegistryRecordCommand,
  ListDiscoverableRegistryRecordsCommand,
} from "@aws-sdk/client-agent-registry";
import {
  AgentRegistryControlClient,
  ListTagsForResourceCommand,
} from "@aws-sdk/client-agent-registry-control";
import {
  CloudFormationClient,
  DescribeStacksCommand,
} from "@aws-sdk/client-cloudformation";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { AssumeRoleCommand, STSClient } from "@aws-sdk/client-sts";

import {
  preparePortfolio,
  sha256Bytes,
  stableAssetId,
} from "../packages/core/dist/index.js";

function option(name, fallback) {
  const prefix = `--${name}=`;
  const value = process.argv.slice(2).find((entry) => entry.startsWith(prefix));
  return value?.slice(prefix.length) ?? fallback;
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

async function assumeRole(
  sts,
  roleArn,
  roleSessionName,
  credentialLabel,
  externalId,
) {
  const response = await sts.send(
    new AssumeRoleCommand({
      RoleArn: roleArn,
      RoleSessionName: roleSessionName,
      DurationSeconds: 3_600,
      ...(externalId === undefined ? {} : { ExternalId: externalId }),
    }),
  );
  const credentials = response.Credentials;
  if (
    credentials?.AccessKeyId === undefined ||
    credentials.SecretAccessKey === undefined ||
    credentials.SessionToken === undefined
  ) {
    throw new Error(
      `AssumeRole did not return ${credentialLabel} credentials.`,
    );
  }
  return {
    accessKeyId: credentials.AccessKeyId,
    secretAccessKey: credentials.SecretAccessKey,
    sessionToken: credentials.SessionToken,
    expiration: credentials.Expiration,
  };
}

async function listDiscoverable(client, registryId) {
  const records = [];
  let nextToken;
  do {
    const response = await client.send(
      new ListDiscoverableRegistryRecordsCommand({
        registryId,
        maxResults: 100,
        nextToken,
      }),
    );
    records.push(...(response.registryRecords ?? []));
    nextToken = response.nextToken;
  } while (nextToken !== undefined);
  return records;
}

function validateDescriptor(record, expected) {
  const descriptors = record.descriptors ?? {};
  switch (expected.template.recordType) {
    case "SKILL":
      if (descriptors.agentSkillsDefinition === undefined) {
        throw new Error(
          `${expected.assetRef} is missing its SKILL descriptor.`,
        );
      }
      break;
    case "MCP":
      if (descriptors.mcpServer === undefined) {
        throw new Error(`${expected.assetRef} is missing its MCP descriptor.`);
      }
      break;
    case "CUSTOM": {
      const data = descriptors.custom?.data;
      if (data === undefined) {
        throw new Error(
          `${expected.assetRef} is missing its CUSTOM descriptor.`,
        );
      }
      const asset = JSON.parse(data);
      if (
        asset.name !== expected.template.name ||
        asset.version !== expected.template.version
      ) {
        throw new Error(
          `${expected.assetRef} CUSTOM descriptor does not match its exact asset identity.`,
        );
      }
      break;
    }
    default:
      throw new Error(
        `${expected.assetRef} uses unsupported record type ${expected.template.recordType}.`,
      );
  }
}

async function bodyBytes(body) {
  if (body === undefined) {
    throw new Error("S3 returned no artifact body.");
  }
  return body.transformToByteArray();
}

function changedBundlePaths(observedBundle, expectedBundle) {
  const observed = new Map(
    (observedBundle.files ?? []).map((entry) => [entry.path, entry.sha256]),
  );
  const expected = new Map(
    (expectedBundle.files ?? []).map((entry) => [entry.path, entry.sha256]),
  );
  return [...new Set([...observed.keys(), ...expected.keys()])]
    .filter((path) => observed.get(path) !== expected.get(path))
    .sort();
}

async function verifyArtifact({
  expected,
  summary,
  record,
  control,
  s3,
  expectedBucket,
}) {
  const recordArn = required(summary.recordArn, "recordArn");
  const tags = (
    await control.send(
      new ListTagsForResourceCommand({ resourceArn: recordArn }),
    )
  ).tags;
  if (record.recordType === "CUSTOM") {
    const data = record.descriptors?.custom?.data;
    if (typeof data !== "string") {
      throw new Error(
        `${expected.assetRef} is missing its CUSTOM asset descriptor.`,
      );
    }
    const asset = JSON.parse(data);
    if (asset.version !== record.recordVersion) {
      throw new Error(
        `${expected.assetRef} descriptor version differs from its Registry version.`,
      );
    }
  }
  const artifact = {
    bucket: required(tags?.["shape:artifact-bucket"], "artifact bucket tag"),
    key: required(tags?.["shape:artifact-key"], "artifact key tag"),
    versionId: required(
      tags?.["shape:artifact-version-id"],
      "artifact version tag",
    ),
    digest: required(tags?.["shape:artifact-sha256"], "artifact digest tag"),
  };
  const { bucket, key, versionId, digest } = artifact;

  if (bucket !== expectedBucket) {
    throw new Error(
      `${expected.assetRef} points to an unexpected artifact store.`,
    );
  }
  if (!key.startsWith("artifacts/") || key.includes("..")) {
    throw new Error(`${expected.assetRef} has an invalid artifact key.`);
  }
  const result = await s3.send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      VersionId: versionId,
    }),
  );
  if (result.VersionId !== versionId) {
    throw new Error(`${expected.assetRef} returned a different S3 version.`);
  }
  const bytes = await bodyBytes(result.Body);
  if (sha256Bytes(bytes) !== digest) {
    throw new Error(`${expected.assetRef} failed exact artifact verification.`);
  }

  const bundle = JSON.parse(new TextDecoder().decode(bytes));
  if (
    bundle.schemaVersion !== "shape.artifact-bundle.v1" ||
    !Array.isArray(bundle.files) ||
    bundle.files.length === 0
  ) {
    throw new Error(
      `${expected.assetRef} artifact is not a valid SHAPE bundle.`,
    );
  }
  if (digest !== expected.digest) {
    const changed = changedBundlePaths(bundle, expected.bundle);
    throw new Error(
      `${expected.assetRef} Registry digest differs from the local exact-version portfolio; changed bundle paths: ${changed.join(", ") || "none"}.`,
    );
  }
}

async function main() {
  const region = option("region", process.env.AWS_REGION ?? "us-west-2");
  const stackName = option("stack-name", "ShapePartnerPortfolio");
  const portfolioPath = resolve(
    option("portfolio", "assets/p2p/portfolio.json"),
  );
  const prepared = await preparePortfolio(portfolioPath);
  const expectedByName = new Map(
    prepared.map((asset) => [stableAssetId(asset.template), asset]),
  );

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
  const expectedBucket = required(
    outputs.ArtifactBucketName,
    "ArtifactBucketName",
  );
  const consumerRoleArn = required(outputs.ConsumerRoleArn, "ConsumerRoleArn");
  const sts = new STSClient({ region });
  const registryCredentials = await assumeRole(
    sts,
    consumerRoleArn,
    "shape-p2p-live-verifier-consumer",
    "consumer",
  );
  const discovery = new AgentRegistryClient({
    region,
    credentials: registryCredentials,
  });
  const control = new AgentRegistryControlClient({
    region,
    credentials: registryCredentials,
  });
  const s3 = new S3Client({
    region,
    credentials: registryCredentials,
  });

  const discoverable = await listDiscoverable(discovery, registryId);
  const selected = discoverable.filter((record) =>
    expectedByName.has(required(record.name, "record name")),
  );
  if (selected.length !== expectedByName.size) {
    const observed = new Set(selected.map((record) => record.name));
    const missing = [...expectedByName.keys()].filter(
      (name) => !observed.has(name),
    );
    throw new Error(
      `Expected ${expectedByName.size} approved P2P records; missing ${missing.join(", ")}.`,
    );
  }

  for (const summary of selected) {
    const name = required(summary.name, "record name");
    const expected = expectedByName.get(name);
    if (expected === undefined) {
      throw new Error(`Unexpected P2P record ${name}.`);
    }
    if (
      summary.status !== "APPROVED" ||
      summary.recordVersion !== expected.template.version ||
      summary.recordType !== expected.template.recordType
    ) {
      throw new Error(
        `${expected.assetRef} is not the expected approved version.`,
      );
    }
  }

  const batch = await discovery.send(
    new BatchGetDiscoverableRegistryRecordCommand({
      entries: [
        {
          registryId,
          recordIds: selected.map((record) =>
            required(record.recordId, "recordId"),
          ),
        },
      ],
    }),
  );
  if ((batch.errors ?? []).length > 0) {
    throw new Error("One or more approved P2P records could not be retrieved.");
  }
  if ((batch.registryRecords ?? []).length !== expectedByName.size) {
    throw new Error(
      "Batch retrieval did not return every approved P2P record.",
    );
  }

  const recordByName = new Map(
    (batch.registryRecords ?? []).map((record) => [
      required(record.name, "record name"),
      record,
    ]),
  );
  for (const summary of selected.sort((left, right) =>
    required(left.name, "record name").localeCompare(
      required(right.name, "record name"),
    ),
  )) {
    const name = required(summary.name, "record name");
    const expected = expectedByName.get(name);
    const record = recordByName.get(name);
    if (expected === undefined || record === undefined) {
      throw new Error(`Missing full record for ${name}.`);
    }
    validateDescriptor(record, expected);
    await verifyArtifact({
      expected,
      summary,
      record,
      control,
      s3,
      expectedBucket,
    });
    console.log(`${expected.assetRef} VERIFIED`);
  }

  console.log(`Verified ${expectedByName.size} approved exact-version assets.`);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
