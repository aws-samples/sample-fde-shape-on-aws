#!/usr/bin/env node
import { Buffer } from "node:buffer";
import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import { AgentRegistryClient } from "@aws-sdk/client-agent-registry";
import {
  AgentRegistryControlClient,
  GetRegistryRecordCommand,
  ListRegistryRecordsCommand,
  TagResourceCommand,
} from "@aws-sdk/client-agent-registry-control";
import {
  CloudFormationClient,
  DescribeStacksCommand,
} from "@aws-sdk/client-cloudformation";
import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { AssumeRoleCommand, STSClient } from "@aws-sdk/client-sts";

import {
  bindPortfolioAsset,
  canonicalizeJson,
  derivePromotedEvent,
  preparePortfolio,
  RegistryConsumer,
  RegistryPublisher,
  resolveExactS3Artifact,
  serializeRegistryRecord,
  sha256Bytes,
  stableAssetId,
  UUID_NAMESPACE_URL,
  uuidV5,
  writeLocalLifecycleEvent,
} from "../packages/core/dist/index.js";
import { runP2PPromotionRegression } from "./run-p2p-promotion-regression.mjs";

export const P2P_SOURCE_ASSET_REF =
  "evaluation-pack.invoice-exception-v1@1.0.1";
export const P2P_PROMOTED_ASSET_REF =
  "evaluation-pack.invoice-exception-v1@1.1.1";
export const P2P_CANDIDATE_PATH =
  "customer-repository/.shape/promotion/evaluation-pack-v1-1/candidate.json";
export const P2P_SUBMISSION_SUMMARY_PATH =
  "evidence/publication-submission-summary.json";
export const P2P_APPROVAL_SUMMARY_PATH =
  "evidence/publication-approval-summary.json";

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
    throw new Error(`AssumeRole did not return ${sessionName} credentials.`);
  }
  return {
    accessKeyId: credentials.AccessKeyId,
    secretAccessKey: credentials.SecretAccessKey,
    sessionToken: credentials.SessionToken,
  };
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
  if (matches.length !== 1) {
    throw new Error(
      `Expected one existing Registry record for ${name}; found ${matches.length}.`,
    );
  }
  return matches[0];
}

function artifactKey(prepared) {
  return [
    "artifacts",
    prepared.template.kind.toLowerCase(),
    prepared.template.name,
    prepared.template.version,
    "bundle.json",
  ].join("/");
}

async function uploadImmutableArtifact(s3, bucket, prepared) {
  const key = artifactKey(prepared);
  try {
    const response = await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: prepared.bytes,
        ContentType: "application/vnd.project-shape.artifact-bundle+json",
        ChecksumAlgorithm: "SHA256",
        IfNoneMatch: "*",
        Metadata: {
          "shape-asset-ref": prepared.assetRef,
          "shape-artifact-sha256": prepared.digest.slice("sha256:".length),
        },
      }),
    );
    return {
      key,
      versionId: required(response.VersionId, "S3 VersionId"),
      status: "UPLOADED",
    };
  } catch (error) {
    if (
      error?.$metadata?.httpStatusCode !== 412 &&
      error?.name !== "PreconditionFailed"
    ) {
      throw error;
    }
    const existing = await s3.send(
      new HeadObjectCommand({ Bucket: bucket, Key: key }),
    );
    if (
      existing.Metadata?.["shape-artifact-sha256"] !==
      prepared.digest.slice("sha256:".length)
    ) {
      throw new Error(
        "The semantic-version artifact key already contains different bytes.",
      );
    }
    return {
      key,
      versionId: required(existing.VersionId, "existing S3 VersionId"),
      status: "ALREADY_UPLOADED",
    };
  }
}

async function waitForDraft(publisher, registryId, recordId, status) {
  if (status === "DRAFT") return;
  if (status === "UPDATING") {
    await publisher.waitForStatus(registryId, recordId, ["DRAFT"], {});
    return;
  }
  throw new Error(
    `Expected DRAFT or UPDATING after record update, got ${status}.`,
  );
}

async function bodyBytes(body) {
  if (body === undefined) {
    throw new Error("S3 returned no promoted artifact body.");
  }
  if (body instanceof Uint8Array) return body;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  return body.transformToByteArray();
}

export async function writeIdempotentJson(path, value) {
  const serialized = `${canonicalizeJson(value)}\n`;
  try {
    await writeFile(path, serialized, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    if ((await readFile(path, "utf8")) !== serialized) {
      throw new Error(`${path} already contains different data.`);
    }
  }
}

function customAssetFromRecord(record) {
  const data = record.descriptors?.custom?.data;
  if (typeof data !== "string") {
    throw new Error("The CUSTOM Registry record omitted its asset descriptor.");
  }
  return JSON.parse(data);
}

function workspacePath(workspace, path, label) {
  const value = required(path, label);
  if (isAbsolute(value)) {
    throw new Error(`${label} must be relative to the promotion workspace.`);
  }
  const absolute = resolve(workspace, value);
  const fromWorkspace = relative(workspace, absolute);
  if (
    fromWorkspace.length === 0 ||
    fromWorkspace.startsWith("..") ||
    isAbsolute(fromWorkspace)
  ) {
    throw new Error(`${label} must remain inside the promotion workspace.`);
  }
  return absolute;
}

function relativeWorkspacePath(workspace, path, label) {
  const value = relative(workspace, resolve(path)).split(sep).join("/");
  workspacePath(workspace, value, label);
  return value;
}

function validatePreparation(preparation) {
  if (
    preparation.schemaVersion !== "shape.p2p-promotion-preparation.v1" ||
    preparation.sourceAssetRef !== P2P_SOURCE_ASSET_REF ||
    preparation.proposedAssetRef !== P2P_PROMOTED_ASSET_REF ||
    preparation.reproduction !== "SYNTHETIC" ||
    preparation.customerFilesCopied !== false ||
    preparation.customerIdentifiersIncluded !== false ||
    preparation.rawCustomerEvidenceIncluded !== false
  ) {
    throw new Error("The promotion preparation evidence is invalid.");
  }
}

function validateCandidate(candidate, preparation, promoted) {
  const { candidateId, ...candidateBody } = candidate;
  if (
    candidate.schemaVersion !== "shape.promotion-candidate.v1" ||
    candidateId !== preparation.candidateId ||
    candidate.assetRef !== P2P_PROMOTED_ASSET_REF ||
    candidate.proposedVersion !== promoted.template.version ||
    candidate.reproduction !== "SYNTHETIC" ||
    candidate.status !== "PREPARED_FOR_REVIEW" ||
    uuidV5(canonicalizeJson(candidateBody), UUID_NAMESPACE_URL) !== candidateId
  ) {
    throw new Error("The promotion candidate is invalid.");
  }
  const candidateFiles = [...candidate.files]
    .map(({ path, digest }) => ({ path, digest }))
    .sort((left, right) => left.path.localeCompare(right.path));
  const preparedFiles = promoted.bundle.files
    .map(({ path, sha256 }) => ({ path, digest: sha256 }))
    .sort((left, right) => left.path.localeCompare(right.path));
  if (canonicalizeJson(candidateFiles) !== canonicalizeJson(preparedFiles)) {
    throw new Error(
      "The reviewed promotion candidate does not match the prepared artifact files.",
    );
  }
}

export async function loadP2PEvaluationPromotionReview(options) {
  const workspace = resolve(options.workspace);
  const preparation = JSON.parse(
    await readFile(
      join(workspace, "evidence/promotion-preparation.json"),
      "utf8",
    ),
  );
  validatePreparation(preparation);
  const portfolioPath = resolve(
    options.portfolio ??
      workspacePath(
        workspace,
        required(preparation.generatedPortfolio, "generatedPortfolio"),
        "generatedPortfolio",
      ),
  );
  const prepared = await preparePortfolio(portfolioPath);
  if (
    prepared.length !== 1 ||
    prepared[0]?.assetRef !== P2P_PROMOTED_ASSET_REF
  ) {
    throw new Error("The generated portfolio must contain only version 1.1.1.");
  }
  const promoted = prepared[0];
  const candidatePath = workspacePath(
    workspace,
    P2P_CANDIDATE_PATH,
    "candidate path",
  );
  const candidateBytes = await readFile(candidatePath);
  const candidate = JSON.parse(candidateBytes.toString("utf8"));
  validateCandidate(candidate, preparation, promoted);
  const candidateDigest = sha256Bytes(candidateBytes);
  const regression = await runP2PPromotionRegression({
    workspace,
    portfolio: portfolioPath,
    python: options.python,
  });
  if (
    regression.outcome !== "PASS" ||
    regression.candidateId !== candidate.candidateId ||
    regression.candidateDigest !== candidateDigest ||
    regression.artifactDigest !== promoted.digest ||
    regression.observedModelOutput !== false ||
    regression.modelQualityClaimed !== false
  ) {
    throw new Error(
      "The promotion executability gate does not match the reviewed candidate and prepared artifact.",
    );
  }
  return {
    workspace,
    preparation,
    portfolioPath,
    portfolioRelativePath: relativeWorkspacePath(
      workspace,
      portfolioPath,
      "portfolio path",
    ),
    promoted,
    candidatePath,
    candidate,
    candidateDigest,
    regression,
  };
}

function assertSubmissionSummary(summary, review) {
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
    summary.registry?.recordVersion !== review.promoted.template.version ||
    summary.registry?.status !== "PENDING_APPROVAL" ||
    summary.priorRevisionRemainedDiscoverableDuringReview !== true ||
    summary.customerDataIncluded !== false ||
    summary.customerIdentifiersIncluded !== false ||
    summary.rawCustomerEvidenceIncluded !== false
  ) {
    throw new Error("The publication submission summary is invalid.");
  }
}

async function readSubmissionSummary(workspace, path) {
  return JSON.parse(
    await readFile(
      resolve(path ?? join(workspace, P2P_SUBMISSION_SUMMARY_PATH)),
      "utf8",
    ),
  );
}

function assertExpectedDescriptor(record, serialized) {
  if (
    record.name !== serialized.name ||
    record.recordType !== serialized.recordType ||
    record.recordVersion !== serialized.recordVersion ||
    canonicalizeJson(record.descriptors) !==
      canonicalizeJson(serialized.descriptors)
  ) {
    throw new Error(
      "The Registry record descriptor does not match the prepared artifact.",
    );
  }
}

async function verifyExactArtifact(s3, artifact, preparedBytes) {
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
      "The exact versioned S3 artifact does not match the prepared artifact.",
    );
  }
}

function submissionSummary(review, registry, artifact) {
  return {
    schemaVersion: "shape.p2p-publication-submission-summary.v1",
    status: "PENDING_APPROVAL",
    assetRef: P2P_PROMOTED_ASSET_REF,
    candidate: {
      path: P2P_CANDIDATE_PATH,
      candidateId: review.candidate.candidateId,
      digest: review.candidateDigest,
    },
    executabilityGate: {
      path: "evidence/promotion-regression.json",
      outcome: review.regression.outcome,
      candidateDigest: review.regression.candidateDigest,
      artifactDigest: review.regression.artifactDigest,
      execution: review.regression.execution,
      observedModelOutput: review.regression.observedModelOutput,
      modelQualityClaimed: review.regression.modelQualityClaimed,
    },
    preparedArtifact: {
      portfolioPath: review.portfolioRelativePath,
      digest: review.promoted.digest,
      bucket: artifact.bucket,
      key: artifact.key,
      versionId: artifact.versionId,
    },
    registry: {
      registryId: registry.registryId,
      recordId: registry.recordId,
      recordArn: registry.recordArn,
      name: registry.name,
      recordType: registry.recordType,
      recordVersion: review.promoted.template.version,
      status: "PENDING_APPROVAL",
    },
    priorRevisionRemainedDiscoverableDuringReview: true,
    customerDataIncluded: false,
    customerIdentifiersIncluded: false,
    rawCustomerEvidenceIncluded: false,
  };
}

async function assertPriorRevisionDiscoverable(consumer, registryId, name) {
  const priorRevision = await consumer.findExact({
    registryId,
    name,
    recordVersion: "1.0.1",
  });
  if (priorRevision === undefined) {
    throw new Error(
      "The prior approved revision was not discoverable during review.",
    );
  }
}

async function recoverSubmittedPromotion({
  review,
  registryId,
  bucket,
  current,
  consumer,
  s3,
}) {
  if (
    current.recordVersion !== review.promoted.template.version ||
    (current.status !== "PENDING_APPROVAL" && current.status !== "APPROVED")
  ) {
    return undefined;
  }
  const artifact = resolveExactS3Artifact(
    customAssetFromRecord(current).source,
  );
  if (
    artifact.bucket !== bucket ||
    artifact.key !== artifactKey(review.promoted) ||
    artifact.digest !== review.promoted.digest
  ) {
    throw new Error(
      "The existing Registry record references a different promoted artifact.",
    );
  }
  const serialized = serializeRegistryRecord(
    bindPortfolioAsset(review.promoted, artifact),
  );
  assertExpectedDescriptor(current, serialized);
  await verifyExactArtifact(s3, artifact, review.promoted.bytes);
  await assertPriorRevisionDiscoverable(consumer, registryId, serialized.name);
  const summary = submissionSummary(
    review,
    {
      registryId,
      recordId: required(current.recordId, "recordId"),
      recordArn: required(current.recordArn, "recordArn"),
      name: serialized.name,
      recordType: serialized.recordType,
    },
    artifact,
  );
  await writeIdempotentJson(
    join(review.workspace, P2P_SUBMISSION_SUMMARY_PATH),
    summary,
  );
  return {
    ...summary,
    status: "SUBMITTED",
    artifactStatus: "ALREADY_UPLOADED",
    registryStatus: current.status,
  };
}

export async function publishP2PEvaluationPromotion(options) {
  const review = await loadP2PEvaluationPromotionReview(options);
  if (options.dryRun) {
    return {
      status: "VALIDATED",
      assetRef: P2P_PROMOTED_ASSET_REF,
      executabilityGate: "PASS",
      artifactStatus: "NOT_UPLOADED",
      registryStatus: "NOT_UPDATED",
    };
  }

  const outputs = await deploymentOutputs(options.region, options.stackName);
  const registryId = required(outputs.RegistryId, "RegistryId");
  const bucket = required(outputs.ArtifactBucketName, "ArtifactBucketName");
  const sts = new STSClient({ region: options.region });
  const publisherCredentials = await assumeRole(
    sts,
    required(outputs.PublisherRoleArn, "PublisherRoleArn"),
    "shape-demo-publisher-submit",
  );
  const publisherClient = new AgentRegistryControlClient({
    region: options.region,
    credentials: publisherCredentials,
  });
  const discoveryClient = new AgentRegistryClient({
    region: options.region,
    credentials: publisherCredentials,
  });
  const s3 = new S3Client({
    region: options.region,
    credentials: publisherCredentials,
  });
  const publisher = new RegistryPublisher(publisherClient);
  const consumer = new RegistryConsumer(discoveryClient);
  const name = stableAssetId(review.promoted.template);
  const existingSummary = await findRecord(publisherClient, registryId, name);
  const recordId = required(existingSummary.recordId, "recordId");
  const current = await publisherClient.send(
    new GetRegistryRecordCommand({ registryId, recordId }),
  );
  const recovered = await recoverSubmittedPromotion({
    review,
    registryId,
    bucket,
    current,
    consumer,
    s3,
  });
  if (recovered !== undefined) return recovered;
  if (current.recordVersion !== "1.0.1" || current.status !== "APPROVED") {
    throw new Error(
      "Submission requires the approved 1.0.1 source revision; an existing 1.1.1 revision must continue through approval or verification.",
    );
  }

  const upload = await uploadImmutableArtifact(s3, bucket, review.promoted);
  const bound = bindPortfolioAsset(review.promoted, {
    bucket,
    key: upload.key,
    versionId: upload.versionId,
  });
  const serialized = serializeRegistryRecord(bound);
  const updated = await publisher.update(registryId, recordId, serialized);
  await waitForDraft(publisher, registryId, recordId, updated.status);
  await publisherClient.send(
    new TagResourceCommand({
      resourceArn: required(current.recordArn, "recordArn"),
      tags: serialized.tags,
    }),
  );
  await publisher.submit(registryId, recordId);
  await publisher.waitForStatus(registryId, recordId, ["PENDING_APPROVAL"], {});
  const pending = await publisherClient.send(
    new GetRegistryRecordCommand({ registryId, recordId }),
  );
  assertExpectedDescriptor(pending, serialized);
  const artifact = {
    bucket,
    key: upload.key,
    versionId: upload.versionId,
    digest: review.promoted.digest,
  };
  await verifyExactArtifact(s3, artifact, review.promoted.bytes);
  await assertPriorRevisionDiscoverable(consumer, registryId, name);
  const summary = submissionSummary(
    review,
    {
      registryId,
      recordId,
      recordArn: required(current.recordArn, "recordArn"),
      name,
      recordType: serialized.recordType,
    },
    artifact,
  );
  await writeIdempotentJson(
    join(review.workspace, P2P_SUBMISSION_SUMMARY_PATH),
    summary,
  );
  return {
    ...summary,
    status: "SUBMITTED",
    artifactStatus: upload.status,
    registryStatus: "PENDING_APPROVAL",
  };
}

export async function verifyP2PEvaluationPromotion(options) {
  const review = await loadP2PEvaluationPromotionReview(options);
  const submission = await readSubmissionSummary(
    review.workspace,
    options.submissionSummary,
  );
  assertSubmissionSummary(submission, review);
  const approval = JSON.parse(
    await readFile(
      resolve(
        options.approvalSummary ??
          join(review.workspace, P2P_APPROVAL_SUMMARY_PATH),
      ),
      "utf8",
    ),
  );
  if (
    approval.schemaVersion !== "shape.p2p-publication-approval-summary.v1" ||
    approval.status !== "APPROVED" ||
    approval.assetRef !== P2P_PROMOTED_ASSET_REF ||
    approval.candidateDigest !== review.candidateDigest ||
    approval.preparedArtifactDigest !== review.promoted.digest ||
    approval.executabilityGatePassed !== true ||
    approval.promotionRegressionCandidateDigest !== review.candidateDigest ||
    approval.promotionRegressionArtifactDigest !== review.promoted.digest ||
    approval.registryId !== submission.registry.registryId ||
    approval.recordId !== submission.registry.recordId ||
    approval.exactVersionedArtifactVerified !== true
  ) {
    throw new Error("The publication approval summary is invalid.");
  }
  if (options.dryRun) {
    return {
      status: "VALIDATED",
      assetRef: P2P_PROMOTED_ASSET_REF,
      executabilityGate: "PASS",
      artifactStatus: "NOT_READ",
      registryStatus: "NOT_READ",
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
      "The deployed Registry or artifact bucket does not match the approved submission.",
    );
  }
  const sts = new STSClient({ region: options.region });
  const publisherCredentials = await assumeRole(
    sts,
    required(outputs.PublisherRoleArn, "PublisherRoleArn"),
    "shape-demo-publisher-verify",
  );
  const publisherClient = new AgentRegistryControlClient({
    region: options.region,
    credentials: publisherCredentials,
  });
  const discoveryClient = new AgentRegistryClient({
    region: options.region,
    credentials: publisherCredentials,
  });
  const s3 = new S3Client({
    region: options.region,
    credentials: publisherCredentials,
  });
  const artifact = {
    bucket: submission.preparedArtifact.bucket,
    key: submission.preparedArtifact.key,
    versionId: submission.preparedArtifact.versionId,
    digest: submission.preparedArtifact.digest,
  };
  const bound = bindPortfolioAsset(review.promoted, artifact);
  const serialized = serializeRegistryRecord(bound);
  const current = await publisherClient.send(
    new GetRegistryRecordCommand({
      registryId: submission.registry.registryId,
      recordId: submission.registry.recordId,
    }),
  );
  if (current.status !== "APPROVED") {
    throw new Error("Final verification requires an approved Registry record.");
  }
  assertExpectedDescriptor(current, serialized);

  const consumer = new RegistryConsumer(discoveryClient);
  const discoverable = await consumer.waitUntilDiscoverable(
    {
      registryId: submission.registry.registryId,
      name: submission.registry.name,
      recordVersion: review.promoted.template.version,
    },
    { timeoutMs: 60_000 },
  );
  const discoverableAsset = customAssetFromRecord(discoverable);
  const discoverableArtifact = resolveExactS3Artifact(discoverableAsset.source);
  if (canonicalizeJson(discoverableArtifact) !== canonicalizeJson(artifact)) {
    throw new Error(
      "The discoverable revision does not reference the approved exact artifact.",
    );
  }
  await verifyExactArtifact(s3, artifact, review.promoted.bytes);

  const promotedEvent = derivePromotedEvent({
    assetRef: P2P_PROMOTED_ASSET_REF,
    occurredAt: options.publishedAt,
    podAlias: options.podAlias,
    engagementRef: options.engagementRef,
    source: "SHAPE_CLI",
    status: "APPROVED",
    recordVersion: review.promoted.template.version,
  });
  await writeLocalLifecycleEvent(
    join(review.workspace, "evidence/events"),
    promotedEvent,
  );
  const summary = {
    schemaVersion: "shape.p2p-publication-summary.v1",
    assetRef: P2P_PROMOTED_ASSET_REF,
    artifactStatus: "ALREADY_UPLOADED",
    registryStatus: "APPROVED",
    approved: true,
    discoverable: true,
    exactDigestVerified: true,
    executabilityGatePassed: true,
    priorRevisionRemainedDiscoverableDuringReview:
      submission.priorRevisionRemainedDiscoverableDuringReview,
    customerDataIncluded: false,
    customerIdentifiersIncluded: false,
    rawCustomerEvidenceIncluded: false,
  };
  await writeIdempotentJson(
    join(review.workspace, "evidence/publication-summary.json"),
    summary,
  );
  return { status: "PUBLISHED", ...summary };
}

async function main() {
  const options = {
    workspace: required(option("workspace"), "--workspace"),
    portfolio: option("portfolio"),
    submissionSummary: option("submission-summary"),
    approvalSummary: option("approval-summary"),
    region: option("region", process.env.AWS_REGION ?? "us-west-2"),
    stackName: option("stack-name", "ShapePartnerPortfolio"),
    publishedAt: option("published-at", new Date().toISOString()),
    podAlias: option("pod-alias", "pod-alpha"),
    engagementRef: option("engagement-ref", "eng-demo0001"),
    dryRun: hasFlag("dry-run"),
    python: option("python", "python3"),
  };
  const result = hasFlag("verify")
    ? await verifyP2PEvaluationPromotion(options)
    : await publishP2PEvaluationPromotion(options);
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
