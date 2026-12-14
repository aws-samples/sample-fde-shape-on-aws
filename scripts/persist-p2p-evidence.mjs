#!/usr/bin/env node
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  CloudFormationClient,
  DescribeStacksCommand,
} from "@aws-sdk/client-cloudformation";
import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { AssumeRoleCommand, STSClient } from "@aws-sdk/client-sts";

import {
  assertBoundary,
  assertEvidenceExportApproval,
  assertPartnerLifecycleEvent,
  canonicalizeJson,
  createEvidenceExportPreview,
  lifecycleEventObjectKey,
  sha256Bytes,
  sha256Canonical,
} from "../packages/core/dist/index.js";

function option(name, fallback) {
  const prefix = `--${name}=`;
  return (
    process.argv
      .slice(2)
      .find((entry) => entry.startsWith(prefix))
      ?.slice(prefix.length) ?? fallback
  );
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

async function assumeEvidenceWriter(region, roleArn) {
  const response = await new STSClient({ region }).send(
    new AssumeRoleCommand({
      RoleArn: roleArn,
      RoleSessionName: "shape-demo-evidence-writer",
      DurationSeconds: 3_600,
    }),
  );
  const credentials = response.Credentials;
  if (
    credentials?.AccessKeyId === undefined ||
    credentials.SecretAccessKey === undefined ||
    credentials.SessionToken === undefined
  ) {
    throw new Error("AssumeRole did not return evidence-writer credentials.");
  }
  return {
    accessKeyId: credentials.AccessKeyId,
    secretAccessKey: credentials.SecretAccessKey,
    sessionToken: credentials.SessionToken,
  };
}

async function readLifecycleEvents(eventDirectory) {
  const names = (await readdir(eventDirectory))
    .filter((name) => name.endsWith(".json"))
    .sort();
  const events = [];
  for (const name of names) {
    const event = JSON.parse(
      await readFile(join(eventDirectory, name), "utf8"),
    );
    assertPartnerLifecycleEvent(event);
    if (name !== `${event.eventId}.json`) {
      throw new Error("Lifecycle event filename does not match its event ID.");
    }
    events.push(event);
  }
  if (events.length === 0) {
    throw new Error("No lifecycle events were found.");
  }
  return events;
}

async function readAttestation(path, events) {
  if (!path) return undefined;
  const attestation = JSON.parse(await readFile(path, "utf8"));
  assertBoundary(attestation);
  if (
    attestation.schemaVersion !== "shape.proof-attestation.v1" ||
    typeof attestation.attestationId !== "string"
  ) {
    throw new Error("The proof attestation is invalid.");
  }
  const digest = sha256Canonical(attestation);
  const proofEvent = events.find(
    (event) =>
      event.eventType === "SHAPE.AssetProven" &&
      event.attestationRef === digest,
  );
  if (proofEvent === undefined) {
    throw new Error(
      "The proof attestation has no matching lifecycle event digest.",
    );
  }
  return { attestation, digest };
}

function isAlreadyRecorded(error) {
  return (
    error?.$metadata?.httpStatusCode === 412 ||
    error?.name === "PreconditionFailed"
  );
}

function intendedBodyBytes(body) {
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof Uint8Array) return Buffer.from(body);
  throw new Error("Evidence writes require an in-memory string or byte body.");
}

async function existingBodyBytes(body) {
  if (body === undefined) {
    throw new Error("S3 returned no existing evidence object body.");
  }
  return Buffer.from(await body.transformToByteArray());
}

async function verifyAlreadyRecorded(s3, input, intendedBytes) {
  const bucket = required(input.Bucket, "evidence bucket");
  const key = required(input.Key, "evidence object key");
  const response = await s3.send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
    }),
  );
  const existingBytes = await existingBodyBytes(response.Body);
  const intendedDigest = sha256Bytes(intendedBytes);
  const existingDigest = sha256Bytes(existingBytes);
  if (
    existingDigest !== intendedDigest ||
    !existingBytes.equals(intendedBytes)
  ) {
    throw new Error(
      `Evidence object ${key} already exists with different bytes (expected ${intendedDigest}, observed ${existingDigest}).`,
    );
  }
}

async function putAppendOnly(s3, input) {
  const body = intendedBodyBytes(input.Body);
  try {
    await s3.send(
      new PutObjectCommand({
        ...input,
        Body: body,
        IfNoneMatch: "*",
        ContentType: "application/json",
      }),
    );
    return "RECORDED";
  } catch (error) {
    if (isAlreadyRecorded(error)) {
      await verifyAlreadyRecorded(s3, input, body);
      return "ALREADY_RECORDED";
    }
    throw error;
  }
}

export async function persistP2PEvidence(options) {
  const eventDirectory = resolve(options.eventDirectory);
  const events = await readLifecycleEvents(eventDirectory);
  const proof = await readAttestation(options.attestationPath, events);
  const exportPreview = await createEvidenceExportPreview({
    destination: {
      accountId: options.partnerAccountId,
      region: options.region,
      stackName: options.stackName,
    },
    events,
    ...(proof === undefined ? {} : { attestation: proof.attestation }),
  });
  if (options.dryRun) {
    return {
      status: "VALIDATED",
      eventCount: events.length,
      attestationCount: proof === undefined ? 0 : 1,
      recorded: 0,
      alreadyRecorded: 0,
      exportPreview,
    };
  }
  const approval = options.approvalPath
    ? JSON.parse(await readFile(resolve(options.approvalPath), "utf8"))
    : options.approval;
  assertEvidenceExportApproval(approval, exportPreview);

  const cloudFormation = new CloudFormationClient({ region: options.region });
  const response = await cloudFormation.send(
    new DescribeStacksCommand({ StackName: options.stackName }),
  );
  const stack = response.Stacks?.[0];
  if (stack === undefined) {
    throw new Error("The partner portfolio stack was not found.");
  }
  const stackArnPrefix = `arn:${stack.StackId?.split(":")[1]}:cloudformation:${options.region}:${options.partnerAccountId}:stack/${options.stackName}/`;
  if (!stack.StackId?.startsWith(stackArnPrefix)) {
    throw new Error(
      "The evidence destination does not match the approved partner account, Region and stack.",
    );
  }
  const outputs = stackOutputs(stack);
  const bucket = required(outputs.EvidenceBucketName, "EvidenceBucketName");
  const roleArn = required(
    outputs.EvidenceWriterRoleArn,
    "EvidenceWriterRoleArn",
  );
  if (roleArn.split(":")[4] !== options.partnerAccountId) {
    throw new Error(
      "The evidence-writer role is outside the approved partner account.",
    );
  }
  const credentials = await assumeEvidenceWriter(options.region, roleArn);
  const s3 = new S3Client({ region: options.region, credentials });
  const results = [];
  for (const event of events) {
    results.push(
      await putAppendOnly(s3, {
        Bucket: bucket,
        Key: lifecycleEventObjectKey(event),
        Body: `${canonicalizeJson(event)}\n`,
        Metadata: {
          "shape-schema": "shape.events.v1",
          "shape-event-id": event.eventId,
        },
      }),
    );
  }
  if (proof !== undefined) {
    results.push(
      await putAppendOnly(s3, {
        Bucket: bucket,
        Key: `attestations/${proof.attestation.attestationId}.json`,
        Body: `${canonicalizeJson(proof.attestation)}\n`,
        Metadata: {
          "shape-schema": "shape.proof-attestation.v1",
          "shape-attestation-sha256": proof.digest.slice("sha256:".length),
        },
      }),
    );
  }
  return {
    status: "PERSISTED",
    eventCount: events.length,
    attestationCount: proof === undefined ? 0 : 1,
    recorded: results.filter((status) => status === "RECORDED").length,
    alreadyRecorded: results.filter((status) => status === "ALREADY_RECORDED")
      .length,
    exportPreviewRef: exportPreview.previewRef,
  };
}

async function main() {
  const workspace = option("workspace");
  const eventDirectory = option(
    "events",
    workspace ? join(workspace, "evidence/events") : undefined,
  );
  const attestationPath = option(
    "attestation",
    workspace ? join(workspace, "evidence/proof-attestation.json") : undefined,
  );
  const result = await persistP2PEvidence({
    region: option("region", process.env.AWS_REGION ?? "us-west-2"),
    stackName: option("stack-name", "ShapePartnerPortfolio"),
    eventDirectory: required(eventDirectory, "--events or --workspace"),
    attestationPath,
    dryRun: hasFlag("dry-run"),
    partnerAccountId: required(
      option("partner-account-id"),
      "--partner-account-id",
    ),
    approvalPath: option("disclosure-approval"),
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

const entryPoint = process.argv[1];
if (
  entryPoint !== undefined &&
  import.meta.url === pathToFileURL(resolve(entryPoint)).href
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
