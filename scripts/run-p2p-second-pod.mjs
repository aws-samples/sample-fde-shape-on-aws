#!/usr/bin/env node
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import process from "node:process";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  DEFAULT_DISCOVERY_QUERY,
  prepareP2PEngagement,
} from "./prepare-p2p-engagement.mjs";
import { canonicalizeJson } from "../packages/core/dist/index.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const DEFAULT_SECOND_POD_ALIAS = "pod-beta";
export const DEFAULT_SECOND_ENGAGEMENT_REF = "eng-demo0002";

function option(name, fallback) {
  const prefix = `--${name}=`;
  return (
    process.argv
      .slice(2)
      .find((entry) => entry.startsWith(prefix))
      ?.slice(prefix.length) ?? fallback
  );
}

function required(value, label) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Missing required value ${label}.`);
  }
  return value;
}

function fixedTimestamp(value, label) {
  const timestamp = required(value, `${label}; provide a fixed UTC timestamp`);
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(timestamp) ||
    !Number.isFinite(Date.parse(timestamp))
  ) {
    throw new Error(`${label} must be a fixed ISO 8601 UTC timestamp.`);
  }
  return timestamp;
}

function orderedTimestamps({ discoveredAt, fetchedAt, activatedAt }) {
  const discovered = fixedTimestamp(discoveredAt, "--discovered-at");
  const fetched = fixedTimestamp(fetchedAt, "--fetched-at");
  const activated = fixedTimestamp(activatedAt, "--activated-at");
  if (
    Date.parse(discovered) >= Date.parse(fetched) ||
    Date.parse(fetched) >= Date.parse(activated)
  ) {
    throw new Error(
      "Second-pod timestamps must be strictly ordered: discovered < fetched < activated.",
    );
  }
  return {
    discoveredAt: discovered,
    fetchedAt: fetched,
    activatedAt: activated,
  };
}

async function assertMissing(path) {
  try {
    await access(path);
    throw new Error(
      "The second-pod workspace must be missing before the transactional run.",
    );
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

function generatedPath(workspace, value, label) {
  const generated = required(value, label);
  if (isAbsolute(generated)) {
    throw new Error(`${label} must be relative to the promotion workspace.`);
  }
  const absolute = resolve(workspace, generated);
  const pathFromWorkspace = relative(workspace, absolute);
  if (
    pathFromWorkspace.length === 0 ||
    pathFromWorkspace.startsWith("..") ||
    isAbsolute(pathFromWorkspace)
  ) {
    throw new Error(`${label} must remain inside the promotion workspace.`);
  }
  return absolute;
}

async function loadPromotionInputs(promotionWorkspace) {
  const preparation = JSON.parse(
    await readFile(
      resolve(promotionWorkspace, "evidence/promotion-preparation.json"),
      "utf8",
    ),
  );
  if (
    preparation.schemaVersion !== "shape.p2p-promotion-preparation.v1" ||
    preparation.reproduction !== "SYNTHETIC" ||
    preparation.customerFilesCopied !== false ||
    preparation.customerIdentifiersIncluded !== false ||
    preparation.rawCustomerEvidenceIncluded !== false
  ) {
    throw new Error("The generated promotion preparation is invalid.");
  }
  return {
    proposedAssetRef: required(
      preparation.proposedAssetRef,
      "promotion proposedAssetRef",
    ),
    portfolio: generatedPath(
      promotionWorkspace,
      preparation.rediscoveryPortfolio,
      "promotion rediscoveryPortfolio",
    ),
    selection: generatedPath(
      promotionWorkspace,
      preparation.rediscoverySelection,
      "promotion rediscoverySelection",
    ),
  };
}

export async function runP2PSecondPod({
  promotionWorkspace,
  workspace = ".shape/work/m7-second-pod",
  activatedAt,
  discoveredAt,
  fetchedAt,
  region = "us-west-2",
  stackName = "ShapePartnerPortfolio",
  registryId,
  artifactBucket,
  artifactReaderRoleArn,
  discoveryQuery = DEFAULT_DISCOVERY_QUERY,
  artifactReaderExternalId,
  podAlias = DEFAULT_SECOND_POD_ALIAS,
  engagementRef = DEFAULT_SECOND_ENGAGEMENT_REF,
  prepareEngagement = prepareP2PEngagement,
} = {}) {
  const timestamps = orderedTimestamps({
    discoveredAt,
    fetchedAt,
    activatedAt,
  });
  const promotionRoot = resolve(
    repositoryRoot,
    required(promotionWorkspace, "--promotion-workspace"),
  );
  const finalWorkspace = resolve(repositoryRoot, workspace);
  await assertMissing(finalWorkspace);
  await mkdir(dirname(finalWorkspace), { recursive: true });
  const transactionWorkspace = await mkdtemp(`${finalWorkspace}.tmp-`);
  const inputs = await loadPromotionInputs(promotionRoot);
  try {
    const result = await prepareEngagement({
      region,
      stackName,
      registryId,
      artifactBucket,
      artifactReaderRoleArn,
      portfolio: inputs.portfolio,
      selection: inputs.selection,
      workspace: transactionWorkspace,
      discoveryQuery,
      artifactReaderExternalId,
      activatedAt: timestamps.activatedAt,
      discoveredAt: timestamps.discoveredAt,
      fetchedAt: timestamps.fetchedAt,
      podAlias,
      engagementRef,
    });

    const summary = {
      schemaVersion: "shape.p2p-second-pod-summary.v1",
      status: "PREPARED",
      proposedAssetRef: inputs.proposedAssetRef,
      podAlias,
      engagementRef,
      discoveredAt: timestamps.discoveredAt,
      fetchedAt: timestamps.fetchedAt,
      activatedAt: timestamps.activatedAt,
      selectedAssetCount: result.selectedAssetCount,
      mcpMatchedAssetCount: result.mcpMatchedAssetCount,
      writtenFileCount: result.applyResult.written.length,
      stagedFileCount: result.applyResult.staged.length,
      overwrittenFileCount: 0,
      lifecycleEventCount: result.lifecycleEventCount,
      exactVersionAndDigestVerified: true,
      activationApplied: true,
      registryDiscoverySource: "SHAPE_MCP",
      customerIdentifiersIncluded: false,
      rawCustomerEvidenceIncluded: false,
    };
    const summaryPath = resolve(
      transactionWorkspace,
      "evidence/second-pod-summary.json",
    );
    const serialized = `${canonicalizeJson(summary)}\n`;
    await mkdir(resolve(transactionWorkspace, "evidence"), { recursive: true });
    await writeFile(summaryPath, serialized, { encoding: "utf8", flag: "wx" });
    await rename(transactionWorkspace, finalWorkspace);
    return summary;
  } catch (error) {
    await rm(transactionWorkspace, { recursive: true, force: true });
    throw error;
  }
}

export function formatP2PSecondPodSummary(summary) {
  return `${JSON.stringify(summary, null, 2)}\n`;
}

async function main() {
  const result = await runP2PSecondPod({
    promotionWorkspace: option("promotion-workspace"),
    workspace: option("workspace", ".shape/work/m7-second-pod"),
    activatedAt: option("activated-at"),
    discoveredAt: option("discovered-at"),
    fetchedAt: option("fetched-at"),
    region: option("region", process.env.AWS_REGION ?? "us-west-2"),
    stackName: option("stack-name", "ShapePartnerPortfolio"),
    registryId: option("registry-id"),
    artifactBucket: option("artifact-bucket"),
    artifactReaderRoleArn: option("artifact-reader-role-arn"),
    discoveryQuery: option("discovery-query", DEFAULT_DISCOVERY_QUERY),
    artifactReaderExternalId: option(
      "artifact-reader-external-id",
      process.env.SHAPE_ARTIFACT_READER_EXTERNAL_ID,
    ),
    podAlias: option("pod-alias", DEFAULT_SECOND_POD_ALIAS),
    engagementRef: option("engagement-ref", DEFAULT_SECOND_ENGAGEMENT_REF),
  });
  process.stdout.write(formatP2PSecondPodSummary(result));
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
