import {
  AgentRegistryControlClient,
  ListRegistryRecordsCommand,
} from "@aws-sdk/client-agent-registry-control";
import { fromIni } from "@aws-sdk/credential-provider-ini";
import { STSClient, AssumeRoleCommand } from "@aws-sdk/client-sts";
import { join } from "node:path";
import { installationRoot } from "./config.mjs";
import {
  bindPortfolioAsset,
  canonicalizeJson,
  preparePortfolio,
  serializeRegistryRecord,
  stableAssetId,
} from "../../packages/core/dist/index.js";
import { createAwsPublicationPorts } from "../aws/workflow-ports.mjs";
import { exactArtifactReferenceFromMcpRecord } from "../aws/registry-mcp.mjs";

export function contributionPreview(config, prepared, operation, reason) {
  return {
    operation,
    assetRef: prepared.assetRef,
    description: prepared.template.description,
    packageDigest: prepared.digest,
    region: config.region,
    registryId: config.registryId,
    artifactBucket: config.artifactBucket,
    artifactKey: `${config.artifactPrefix}${prepared.template.kind.toLowerCase()}/${prepared.template.name}/${prepared.template.version}/bundle.json`,
    ...(operation === "approve-contribution" ? { reason } : {}),
  };
}

async function controlClient(config, operation) {
  const authority =
    operation === "submit-contribution" ? "publisher" : "curator";
  const source = fromIni({ profile: config[`${authority}Profile`] });
  let credentials = source;
  if (config[`${authority}RoleArn`]) {
    // The named profile is always explicit; a missing profile never falls back.
    const result = await new STSClient({
      region: config.region,
      credentials: source,
    }).send(
      new AssumeRoleCommand({
        RoleArn: config[`${authority}RoleArn`],
        RoleSessionName: "shape-contribution-lookup",
        DurationSeconds: 900,
      }),
    );
    if (
      !result.Credentials?.AccessKeyId ||
      !result.Credentials.SecretAccessKey ||
      !result.Credentials.SessionToken
    )
      throw new Error("The contribution role returned incomplete credentials.");
    credentials = {
      accessKeyId: result.Credentials.AccessKeyId,
      secretAccessKey: result.Credentials.SecretAccessKey,
      sessionToken: result.Credentials.SessionToken,
    };
  }
  return new AgentRegistryControlClient({ region: config.region, credentials });
}

export async function findContributionRecord(
  config,
  prepared,
  operation,
  dependencies = {},
) {
  const client = await (dependencies.controlClient ?? controlClient)(
    config,
    operation,
  );
  const name = stableAssetId(prepared.template);
  const matches = [];
  let nextToken;
  do {
    const page = await client.send(
      new ListRegistryRecordsCommand({
        registryId: config.registryId,
        filters: [{ name: "name", values: [name] }],
        ...(nextToken ? { nextToken } : {}),
      }),
    );
    matches.push(
      ...(page.registryRecords ?? []).filter(
        (record) =>
          record.name === name &&
          record.recordVersion === prepared.template.version,
      ),
    );
    nextToken = page.nextToken;
  } while (nextToken);
  if (matches.length > 1)
    throw new Error(
      "Registry returned duplicate exact contribution versions. Resolve them before continuing.",
    );
  return matches[0];
}

export async function boundContributions(config) {
  if (config.starterPortfolio === "p2p")
    return preparePortfolio(
      join(installationRoot, "assets/p2p/portfolio.json"),
      config.artifactLimits,
    );
  if (!config.portfolioPath)
    throw new Error(
      "Bind your contribution portfolio with shape configure --portfolio before using publication workflows.",
    );
  return preparePortfolio(config.portfolioPath, config.artifactLimits);
}

export function createContributionPorts(
  config,
  prepared,
  operation,
  preview,
  dependencies = {},
) {
  const needed = operation === "submit-contribution" ? "submit" : "curate";
  if (config.mode !== "partner" || !config.capabilities.includes(needed))
    throw new Error(
      "This connection does not install the required partner authority.",
    );
  if (
    operation === "submit-contribution" &&
    prepared.template.publicationState !== "PUBLISHED"
  )
    throw new Error(
      `Cannot submit an asset in ${prepared.template.publicationState} state. ` +
        "Only PUBLISHED assets can be submitted. Complete release review and revalidate the package before submission.",
    );
  const reason = preview?.reason;
  if (
    operation === "approve-contribution" &&
    (typeof reason !== "string" ||
      !reason.trim() ||
      reason.length > 1000 ||
      reason === "REPLACE_WITH_YOUR_CONTENT_REVIEW_REASON")
  )
    throw new Error(
      "Curator approval requires a concrete review reason of 1–1000 characters.",
    );
  const expected = contributionPreview(config, prepared, operation, reason);
  if (canonicalizeJson(preview) !== canonicalizeJson(expected))
    throw new Error(
      "The request differs from the host-bound exact contribution preview. Read shape://connection/contributions.",
    );
  const aws = (dependencies.publicationPorts ?? createAwsPublicationPorts)(
    config,
  );
  return {
    async readPackageDigest() {
      const current = await (dependencies.prepare ?? boundContributions)(
        config,
      );
      const match = current.filter(
        (asset) => asset.assetRef === prepared.assetRef,
      );
      if (match.length !== 1)
        throw new Error(
          "The bound contribution disappeared or became ambiguous.",
        );
      return match[0].digest;
    },
    async execute() {
      const existing = await (
        dependencies.findRecord ?? findContributionRecord
      )(config, prepared, operation);
      if (operation === "submit-contribution") {
        const exact = await aws.publishArtifact({
          prepared,
          key: expected.artifactKey,
        });
        const record = serializeRegistryRecord(
          bindPortfolioAsset(prepared, exact),
          prepared.nativeDescriptor,
        );
        return aws.submit({
          record,
          ...(existing ? { recordId: existing.recordId } : {}),
        });
      }
      if (!existing?.recordId)
        throw new Error(
          "No submitted exact Registry version exists for curator review.",
        );
      const actual = await aws.review({ recordId: existing.recordId });
      const source = exactArtifactReferenceFromMcpRecord(actual);
      if (
        source.bucket !== config.artifactBucket ||
        source.key !== expected.artifactKey ||
        !source.versionId ||
        source.digest !== prepared.digest
      )
        throw new Error(
          "The Registry record does not bind the exact reviewed contribution bytes and target.",
        );
      const record = serializeRegistryRecord(
        bindPortfolioAsset(prepared, {
          bucket: source.bucket,
          key: source.key,
          versionId: source.versionId,
        }),
        prepared.nativeDescriptor,
      );
      if (operation === "review-contribution")
        return aws.review({
          recordId: existing.recordId,
          expectedRecord: record,
        });
      return aws.approve({
        recordId: existing.recordId,
        reason,
        expectedRecord: record,
      });
    },
  };
}
