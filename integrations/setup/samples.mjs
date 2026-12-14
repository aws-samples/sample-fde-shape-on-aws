import { join } from "node:path";
import {
  preparePortfolio,
  runWorkflowOperation,
  sha256Canonical,
  fetchExactS3Artifact,
} from "../../packages/core/dist/index.js";
import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { STSClient, AssumeRoleCommand } from "@aws-sdk/client-sts";
import { fromIni } from "@aws-sdk/credential-provider-ini";
import { installationRoot } from "./config.mjs";
import {
  contributionPreview,
  createContributionPorts,
  findContributionRecord,
} from "./contributions.mjs";
import { createAwsPublicationPorts } from "../aws/workflow-ports.mjs";
import { exactArtifactReferenceFromMcpRecord } from "../aws/registry-mcp.mjs";

export async function installSamples(config, options = {}, dependencies = {}) {
  if (config.mode !== "partner" || !config.capabilities.includes("submit"))
    throw new Error(
      "Starter installation requires a configured partner submit connection.",
    );
  const portfolioPath = join(
    options.root ?? installationRoot,
    "assets/p2p/portfolio.json",
  );
  const prepare =
    dependencies.prepare ??
    (() => preparePortfolio(portfolioPath, config.artifactLimits));
  const prepared = await prepare();
  const previews = prepared.map((asset) =>
    contributionPreview(config, asset, "submit-contribution"),
  );
  const preview = {
    sample: "procure-to-pay invoice exceptions",
    expectedPublisherAccount: config.registryOwnerAccount,
    publisherProfile: config.publisherProfile,
    ...(config.publisherRoleArn
      ? { publisherRoleArn: config.publisherRoleArn }
      : {}),
    assets: previews,
    curatorApproval: false,
  };
  const digest = sha256Canonical(preview);
  if (options.dryRun)
    return {
      schemaVersion: "shape.sample-installation.v1",
      dryRun: true,
      preview,
      digest,
      awsWrites: false,
    };
  if (
    !dependencies.requestApproval ||
    (await dependencies.requestApproval({
      label: "SUBMIT_EXACT_STARTER_PORTFOLIO",
      preview,
      digest,
    })) !== true
  )
    throw new Error(
      "The operator did not approve the exact starter portfolio. Nothing was submitted.",
    );
  const afterApproval = await prepare();
  if (
    sha256Canonical({
      ...preview,
      assets: afterApproval.map((asset) =>
        contributionPreview(config, asset, "submit-contribution"),
      ),
    }) !== digest
  )
    throw new Error(
      "The starter portfolio changed during approval. Nothing was submitted.",
    );
  const completed = [];
  for (const asset of prepared) {
    try {
      const exactPreview = contributionPreview(
        config,
        asset,
        "submit-contribution",
      );
      const sampleConfig = { ...config, portfolioPath };
      const ports = createContributionPorts(
        sampleConfig,
        asset,
        "submit-contribution",
        exactPreview,
        {
          ...dependencies,
          // Only the release-owned sample directory is admitted by this CLI operation.
          prepare,
        },
      );
      const result = await runWorkflowOperation(
        "submit-contribution",
        {
          packageDigest: asset.digest,
          preview: exactPreview,
        },
        {
          publicationPorts: ports,
          requestApproval: async ({ preview: requested }) =>
            previews.some(
              (approved) =>
                sha256Canonical(approved) === sha256Canonical(requested),
            ),
        },
      );
      completed.push({ assetRef: asset.assetRef, status: result.status });
    } catch {
      const error = new Error(
        "Starter submission stopped. Completed stages are retained; rerun the same exact portfolio after correcting access or conflicts. No cross-service rollback is claimed.",
      );
      error.completed = completed;
      error.failedAsset = asset.assetRef;
      throw error;
    }
  }
  return {
    schemaVersion: "shape.sample-installation.v1",
    completed,
    next: "A separate authorized curator must inspect content and approve pending records.",
    nativeExecution: "NOT RUN",
  };
}

async function readCuratorArtifact(config, reference) {
  let credentials = fromIni({ profile: config.curatorProfile });
  if (config.curatorRoleArn) {
    const result = await new STSClient({
      region: config.region,
      credentials,
    }).send(
      new AssumeRoleCommand({
        RoleArn: config.curatorRoleArn,
        RoleSessionName: "shape-starter-content-review",
        DurationSeconds: 900,
      }),
    );
    if (
      !result.Credentials?.AccessKeyId ||
      !result.Credentials.SecretAccessKey ||
      !result.Credentials.SessionToken
    )
      throw new Error("Curator role returned incomplete credentials.");
    credentials = {
      accessKeyId: result.Credentials.AccessKeyId,
      secretAccessKey: result.Credentials.SecretAccessKey,
      sessionToken: result.Credentials.SessionToken,
    };
  }
  const client = new S3Client({ region: config.region, credentials });
  return fetchExactS3Artifact(
    reference,
    {
      async getObject(input) {
        const result = await client.send(
          new GetObjectCommand({
            Bucket: input.bucket,
            Key: input.key,
            VersionId: input.versionId,
          }),
          { abortSignal: input.abortSignal },
        );
        if (!result.Body)
          throw new Error("The exact submitted artifact has no content.");
        return { body: result.Body, versionId: result.VersionId };
      },
    },
    config.artifactLimits,
  );
}

/** Starter-only convenience: verify the submitted bytes, then use existing curator workflows. */
export async function reviewSamples(config, dependencies = {}) {
  if (config.mode !== "partner" || !config.capabilities.includes("curate"))
    throw new Error(
      "Sample review requires separate partner curator authority.",
    );
  let reason = dependencies.reason;
  const prepare =
    dependencies.prepare ??
    (() =>
      preparePortfolio(
        join(installationRoot, "assets/p2p/portfolio.json"),
        config.artifactLimits,
      ));
  const prepared = await prepare();
  const aws = (dependencies.publicationPorts ?? createAwsPublicationPorts)(
    config,
  );
  const read = dependencies.readArtifact ?? readCuratorArtifact;
  const check = async (asset) => {
    const record = await (dependencies.findRecord ?? findContributionRecord)(
      config,
      asset,
      "review-contribution",
    );
    if (!record?.recordId)
      throw new Error(`No submitted version exists for ${asset.assetRef}.`);
    const actual = await aws.review({ recordId: record.recordId });
    const reference = exactArtifactReferenceFromMcpRecord(actual);
    const preview = contributionPreview(config, asset, "review-contribution");
    if (
      reference.bucket !== config.artifactBucket ||
      reference.key !== preview.artifactKey ||
      !reference.versionId ||
      reference.digest !== asset.digest
    )
      throw new Error(
        "Submitted starter metadata differs from the exact local sample.",
      );
    const downloaded = await read(config, reference);
    if (!Buffer.from(downloaded.bytes).equals(Buffer.from(asset.bytes)))
      throw new Error(
        "Submitted starter content differs from the local sample. No approval was requested.",
      );
    return {
      assetRef: asset.assetRef,
      status: actual.status,
      packageDigest: asset.digest,
      immutableArtifact: reference,
      contentDirectory: join(installationRoot, "assets/p2p", asset.directory),
      files: asset.bundle.files.map(({ path }) => path),
    };
  };
  const assets = [];
  for (const asset of prepared) assets.push(await check(asset));
  dependencies.progress?.(
    `Verified exact submitted content. Inspect these source directories before approving:\n${assets.map((entry) => entry.contentDirectory).join("\n")}`,
  );
  reason ??= await dependencies.reviewReason?.(assets);
  if (!reason?.trim() || reason.length > 1000)
    throw new Error(
      "Inspect the sample source and supply a concrete curator review reason. Pending assets were not approved.",
    );
  const preview = {
    registryId: config.registryId,
    curatorProfile: config.curatorProfile,
    reason,
    assets,
    independentHumanReviewClaimed: false,
  };
  if (
    !(await dependencies.requestApproval?.({
      label: "APPROVE_REVIEWED_STARTER_CONTENT",
      preview,
      digest: sha256Canonical(preview),
    }))
  )
    throw new Error(
      "Curator approval declined. Submitted assets remain in their actual Registry state.",
    );
  const completed = [];
  for (let index = 0; index < prepared.length; index++) {
    const asset = prepared[index];
    try {
      const refreshed = (await prepare()).find(
        (entry) => entry.assetRef === asset.assetRef,
      );
      if (!refreshed || refreshed.digest !== asset.digest)
        throw new Error("Local starter bytes changed during review.");
      const current = await check(refreshed);
      if (sha256Canonical(current) !== sha256Canonical(assets[index]))
        throw new Error("The submitted version changed during review.");
      // Registry approval is retained, not recreated. Exact metadata and S3
      // bytes were still rechecked above; this is not a blanket status skip.
      if (current.status === "APPROVED") {
        completed.push({ assetRef: asset.assetRef, status: "APPROVED" });
        continue;
      }
      const exactPreview = contributionPreview(
        config,
        asset,
        "approve-contribution",
        reason,
      );
      const ports = createContributionPorts(
        { ...config, starterPortfolio: "p2p" },
        asset,
        "approve-contribution",
        exactPreview,
        { ...dependencies, prepare },
      );
      const result = await runWorkflowOperation(
        "approve-contribution",
        { packageDigest: asset.digest, preview: exactPreview },
        {
          publicationPorts: ports,
          requestApproval: async ({ preview: requested }) =>
            sha256Canonical(requested) === sha256Canonical(exactPreview),
        },
      );
      completed.push({ assetRef: asset.assetRef, status: result.status });
    } catch {
      const error = new Error(
        "Starter review stopped. Completed approvals are retained; rerun after inspecting the exact failed asset. No blanket approval or rollback occurred.",
      );
      error.completed = completed;
      error.failedAsset = asset.assetRef;
      throw error;
    }
  }
  return {
    schemaVersion: "shape.sample-review.v1",
    completed,
    nativeExecution: "NOT RUN",
  };
}
