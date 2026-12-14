#!/usr/bin/env node
import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  AgentRegistryControlClient,
  GetRegistryRecordCommand,
} from "@aws-sdk/client-agent-registry-control";
import {
  CloudFormationClient,
  DescribeStacksCommand,
} from "@aws-sdk/client-cloudformation";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { AssumeRoleCommand, STSClient } from "@aws-sdk/client-sts";

import {
  bindPortfolioAsset,
  canonicalizeJson,
  RegistryCurator,
  serializeRegistryRecord,
  sha256Bytes,
  stableAssetId,
} from "../packages/core/dist/index.js";
import {
  loadP2PEvaluationPromotionReview,
  P2P_CANDIDATE_PATH,
  P2P_PROMOTED_ASSET_REF,
  P2P_SUBMISSION_SUMMARY_PATH,
  writeIdempotentJson,
} from "./publish-p2p-evaluation-promotion.mjs";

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

async function deploymentOutputs(region, stackName) {
  const cloudFormation = new CloudFormationClient({ region });
  const response = await cloudFormation.send(
    new DescribeStacksCommand({ StackName: stackName }),
  );
  const stack = response.Stacks?.[0];
  if (stack === undefined) {
    throw new Error("The partner portfolio stack was not found.");
  }
  return stackOutputs(stack);
}

async function assumeCuratorRole(region, roleArn) {
  const response = await new STSClient({ region }).send(
    new AssumeRoleCommand({
      RoleArn: roleArn,
      RoleSessionName: "shape-demo-curator-approve",
      DurationSeconds: 3_600,
    }),
  );
  const credentials = response.Credentials;
  if (
    credentials?.AccessKeyId === undefined ||
    credentials.SecretAccessKey === undefined ||
    credentials.SessionToken === undefined
  ) {
    throw new Error("AssumeRole did not return curator credentials.");
  }
  return {
    accessKeyId: credentials.AccessKeyId,
    secretAccessKey: credentials.SecretAccessKey,
    sessionToken: credentials.SessionToken,
  };
}

function validateSubmissionSummary(summary, review) {
  if (
    summary.schemaVersion !== "shape.p2p-publication-submission-summary.v1" ||
    summary.status !== "PENDING_APPROVAL" ||
    summary.assetRef !== P2P_PROMOTED_ASSET_REF ||
    summary.candidate?.path !== P2P_CANDIDATE_PATH ||
    summary.candidate?.candidateId !== review.candidate.candidateId ||
    summary.candidate?.digest !== review.candidateDigest ||
    summary.executabilityGate?.outcome !== "PASS" ||
    summary.executabilityGate?.candidateDigest !== review.candidateDigest ||
    summary.executabilityGate?.artifactDigest !== review.promoted.digest ||
    summary.preparedArtifact?.portfolioPath !== review.portfolioRelativePath ||
    summary.preparedArtifact?.digest !== review.promoted.digest ||
    summary.registry?.name !== stableAssetId(review.promoted.template) ||
    summary.registry?.recordType !== review.promoted.template.recordType ||
    summary.registry?.recordVersion !== review.promoted.template.version ||
    summary.registry?.status !== "PENDING_APPROVAL" ||
    summary.priorRevisionRemainedDiscoverableDuringReview !== true ||
    summary.customerDataIncluded !== false ||
    summary.customerIdentifiersIncluded !== false ||
    summary.rawCustomerEvidenceIncluded !== false
  ) {
    throw new Error(
      "The submission summary does not match the reviewed candidate and prepared artifact.",
    );
  }
  required(summary.preparedArtifact.bucket, "submission artifact bucket");
  required(summary.preparedArtifact.key, "submission artifact key");
  required(summary.preparedArtifact.versionId, "submission artifact versionId");
  required(summary.registry.registryId, "submission registryId");
  required(summary.registry.recordId, "submission recordId");
  required(summary.registry.recordArn, "submission recordArn");
  required(summary.registry.name, "submission record name");
  required(summary.registry.recordType, "submission record type");
}

function assertApprovableDescriptor(record, serialized, summary) {
  if (
    (record.status !== "PENDING_APPROVAL" && record.status !== "APPROVED") ||
    record.recordId !== summary.registry.recordId ||
    record.recordArn !== summary.registry.recordArn ||
    record.name !== serialized.name ||
    record.recordType !== serialized.recordType ||
    record.recordVersion !== serialized.recordVersion ||
    canonicalizeJson(record.descriptors) !==
      canonicalizeJson(serialized.descriptors)
  ) {
    throw new Error(
      "The Registry record does not match the submitted reviewed descriptor in an approvable state.",
    );
  }
}

async function bodyBytes(body) {
  if (body === undefined) {
    throw new Error("S3 returned no submitted artifact body.");
  }
  if (body instanceof Uint8Array) return body;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  return body.transformToByteArray();
}

async function verifyExactVersionedArtifact(s3, summary, preparedBytes) {
  const artifact = summary.preparedArtifact;
  const response = await s3.send(
    new GetObjectCommand({
      Bucket: artifact.bucket,
      Key: artifact.key,
      VersionId: artifact.versionId,
    }),
  );
  const bytes = await bodyBytes(response.Body);
  if (
    response.VersionId !== artifact.versionId ||
    sha256Bytes(bytes) !== artifact.digest ||
    !Buffer.from(bytes).equals(Buffer.from(preparedBytes))
  ) {
    throw new Error(
      "The exact versioned S3 bytes do not match the reviewed prepared artifact.",
    );
  }
}

export async function approveP2PEvaluationPromotion(options) {
  const review = await loadP2PEvaluationPromotionReview(options);
  const submissionPath = resolve(
    options.submissionSummary ??
      join(review.workspace, P2P_SUBMISSION_SUMMARY_PATH),
  );
  const submission = JSON.parse(await readFile(submissionPath, "utf8"));
  validateSubmissionSummary(submission, review);
  if (options.dryRun) {
    return {
      status: "VALIDATED",
      assetRef: P2P_PROMOTED_ASSET_REF,
      executabilityGate: "PASS",
      candidateDigestVerified: true,
      preparedArtifactDigestVerified: true,
      registryStatus: "NOT_READ",
      artifactStatus: "NOT_READ",
    };
  }

  const outputs = await deploymentOutputs(options.region, options.stackName);
  if (
    required(outputs.RegistryId, "RegistryId") !==
      submission.registry.registryId ||
    required(outputs.ArtifactBucketName, "ArtifactBucketName") !==
      submission.preparedArtifact.bucket
  ) {
    throw new Error(
      "The deployed Registry or artifact bucket does not match the submission summary.",
    );
  }
  const curatorCredentials = await assumeCuratorRole(
    options.region,
    required(outputs.CuratorRoleArn, "CuratorRoleArn"),
  );
  const curatorClient = new AgentRegistryControlClient({
    region: options.region,
    credentials: curatorCredentials,
  });
  const s3 = new S3Client({
    region: options.region,
    credentials: curatorCredentials,
  });
  const artifact = {
    bucket: submission.preparedArtifact.bucket,
    key: submission.preparedArtifact.key,
    versionId: submission.preparedArtifact.versionId,
  };
  const bound = bindPortfolioAsset(review.promoted, artifact);
  const serialized = serializeRegistryRecord(bound);
  const current = await curatorClient.send(
    new GetRegistryRecordCommand({
      registryId: submission.registry.registryId,
      recordId: submission.registry.recordId,
    }),
  );
  assertApprovableDescriptor(current, serialized, submission);
  await verifyExactVersionedArtifact(s3, submission, review.promoted.bytes);

  if (current.status === "PENDING_APPROVAL") {
    const curator = new RegistryCurator(curatorClient);
    await curator.approve(
      submission.registry.registryId,
      submission.registry.recordId,
      options.statusReason,
    );
    await curator.waitForStatus(
      submission.registry.registryId,
      submission.registry.recordId,
      ["APPROVED"],
      {},
    );
  }
  const summary = {
    schemaVersion: "shape.p2p-publication-approval-summary.v1",
    status: "APPROVED",
    assetRef: P2P_PROMOTED_ASSET_REF,
    candidateDigest: review.candidateDigest,
    preparedArtifactDigest: review.promoted.digest,
    executabilityGatePassed: true,
    promotionRegressionCandidateDigest: review.regression.candidateDigest,
    promotionRegressionArtifactDigest: review.regression.artifactDigest,
    registryId: submission.registry.registryId,
    recordId: submission.registry.recordId,
    descriptorVerified: true,
    exactVersionedArtifactVerified: true,
    customerDataIncluded: false,
    customerIdentifiersIncluded: false,
    rawCustomerEvidenceIncluded: false,
  };
  await writeIdempotentJson(
    join(review.workspace, "evidence/publication-approval-summary.json"),
    summary,
  );
  return summary;
}

async function main() {
  const result = await approveP2PEvaluationPromotion({
    workspace: required(option("workspace"), "--workspace"),
    portfolio: option("portfolio"),
    submissionSummary: option("submission-summary"),
    region: option("region", process.env.AWS_REGION ?? "us-west-2"),
    stackName: option("stack-name", "ShapePartnerPortfolio"),
    statusReason: option(
      "status-reason",
      "Synthetic regression pack reviewed for customer-independent reuse.",
    ),
    dryRun: hasFlag("dry-run"),
    python: option("python", "python3"),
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
