#!/usr/bin/env node
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  aggregatePortfolioEvidence,
  assertPartnerLifecycleEvent,
  canonicalizeJson,
  sha256Bytes,
} from "../packages/core/dist/index.js";

const evaluationAssetId = "evaluation-pack.invoice-exception-v1";
const releases = new Map([
  ["1.0.0", "1.1.0"],
  ["1.0.1", "1.1.1"],
  ["1.0.3", "1.1.3"],
]);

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
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing required value ${label}.`);
  }
  return value;
}

async function readEvents(directories) {
  const events = [];
  for (const directory of directories) {
    for (const name of (await readdir(directory))
      .filter((entry) => entry.endsWith(".json"))
      .sort()) {
      const event = JSON.parse(
        await readFile(resolve(directory, name), "utf8"),
      );
      assertPartnerLifecycleEvent(event);
      events.push(event);
    }
  }
  return events;
}

async function readEvidence(path, schemaVersion) {
  const bytes = await readFile(resolve(path));
  const value = JSON.parse(bytes.toString("utf8"));
  if (value.schemaVersion !== schemaVersion) {
    throw new Error(`Evidence file does not match ${schemaVersion}.`);
  }
  return { value, digest: sha256Bytes(bytes) };
}

function oneEvent(events, predicate, label) {
  const matches = events.filter(predicate);
  if (matches.length !== 1) {
    throw new Error(`Expected one ${label} event; found ${matches.length}.`);
  }
  return matches[0];
}

function requireCausalLifecycle(events, assetV1, assetV11) {
  const firstFetched = oneEvent(
    events,
    (event) =>
      event.eventType === "SHAPE.AssetFetched" && event.assetRef === assetV1,
    "first-pod source fetch",
  );
  const firstActivated = oneEvent(
    events,
    (event) =>
      event.eventType === "SHAPE.AssetActivated" && event.assetRef === assetV1,
    "first-pod source activation",
  );
  const firstProven = oneEvent(
    events,
    (event) =>
      event.eventType === "SHAPE.AssetProven" &&
      event.assetRef === assetV1 &&
      event.proofResult === "PROVEN",
    "first-pod source proof",
  );
  const promoted = oneEvent(
    events,
    (event) =>
      event.eventType === "SHAPE.AssetPromoted" && event.assetRef === assetV11,
    "reviewed promotion",
  );
  const rediscovered = oneEvent(
    events,
    (event) =>
      event.eventType === "SHAPE.AssetRediscovered" &&
      event.assetRef === assetV11 &&
      event.source === "SHAPE_MCP",
    "second-pod exact MCP rediscovery",
  );
  const secondFetched = oneEvent(
    events,
    (event) =>
      event.eventType === "SHAPE.AssetFetched" && event.assetRef === assetV11,
    "second-pod promoted asset fetch",
  );
  const secondActivated = oneEvent(
    events,
    (event) =>
      event.eventType === "SHAPE.AssetActivated" && event.assetRef === assetV11,
    "second-pod promoted asset activation",
  );
  const firstIdentity = `${firstActivated.podAlias}/${firstActivated.engagementRef}`;
  for (const event of [firstFetched, firstProven, promoted]) {
    if (`${event.podAlias}/${event.engagementRef}` !== firstIdentity) {
      throw new Error("First-pod lifecycle attribution is inconsistent.");
    }
  }
  const secondIdentity = `${secondActivated.podAlias}/${secondActivated.engagementRef}`;
  for (const event of [rediscovered, secondFetched]) {
    if (`${event.podAlias}/${event.engagementRef}` !== secondIdentity) {
      throw new Error("Second-pod lifecycle attribution is inconsistent.");
    }
  }
  if (firstIdentity === secondIdentity) {
    throw new Error(
      "Compounding requires distinct opaque pod or engagement attribution.",
    );
  }
  const ordered = [
    firstFetched,
    firstActivated,
    firstProven,
    promoted,
    rediscovered,
    secondFetched,
    secondActivated,
  ].map((event) => Date.parse(event.occurredAt));
  if (ordered.some((value, index) => index > 0 && value < ordered[index - 1])) {
    throw new Error("Lifecycle evidence is not causally ordered.");
  }
  return {
    first: {
      podAlias: firstActivated.podAlias,
      engagementRef: firstActivated.engagementRef,
    },
    second: {
      podAlias: secondActivated.podAlias,
      engagementRef: secondActivated.engagementRef,
    },
  };
}

function requireCompoundingEvidence(summary, sourceVersion, promotedVersion) {
  const asset = summary.assets.find(
    (entry) => entry.assetId === evaluationAssetId,
  );
  if (asset === undefined) {
    throw new Error("The evaluation-pack lifecycle evidence is missing.");
  }
  const v1 = asset.versions.find((entry) => entry.version === sourceVersion);
  const v11 = asset.versions.find((entry) => entry.version === promotedVersion);
  if (
    !asset.reused ||
    asset.distinctEngagements < 2 ||
    (v1?.lifecycle.activated ?? 0) < 1 ||
    (v11?.lifecycle.activated ?? 0) < 1 ||
    (v11?.lifecycle.promoted ?? 0) < 1 ||
    (v11?.lifecycle.rediscovered ?? 0) < 1
  ) {
    throw new Error(
      "The evidence does not show promotion, next-engagement rediscovery, and activation-derived reuse.",
    );
  }
  return asset;
}

export async function reportP2PCompounding(options) {
  const directories = options.eventDirectories.map((path) => resolve(path));
  const events = await readEvents(directories);
  const [proof, regression, publication, secondPod] = await Promise.all([
    readEvidence(options.proofAttestation, "shape.proof-attestation.v1"),
    readEvidence(
      options.promotionRegression,
      "shape.p2p-promotion-executability.v1",
    ),
    readEvidence(
      options.publicationSummary,
      "shape.p2p-publication-summary.v1",
    ),
    readEvidence(options.secondPodSummary, "shape.p2p-second-pod-summary.v1"),
  ]);
  const sourceVersion = proof.value.assetRef?.split("@").at(-1);
  const promotedVersion = releases.get(sourceVersion);
  if (!promotedVersion)
    throw new Error(
      "Unrecognized evaluation-pack revision in proof attestation.",
    );
  const assetV1 = `${evaluationAssetId}@${sourceVersion}`;
  const assetV11 = `${evaluationAssetId}@${promotedVersion}`;
  const lifecycle = requireCausalLifecycle(events, assetV1, assetV11);
  if (
    proof.value.assetRef !== assetV1 ||
    proof.value.result !== "PROVEN" ||
    proof.value.eligibleForPartnerEvidence !== true ||
    regression.value.assetRef !== assetV11 ||
    regression.value.outcome !== "PASS" ||
    regression.value.observedModelOutput !== false ||
    regression.value.modelQualityClaimed !== false ||
    publication.value.assetRef !== assetV11 ||
    publication.value.approved !== true ||
    publication.value.discoverable !== true ||
    publication.value.exactDigestVerified !== true ||
    publication.value.executabilityGatePassed !== true ||
    secondPod.value.proposedAssetRef !== assetV11 ||
    secondPod.value.podAlias !== lifecycle.second.podAlias ||
    secondPod.value.engagementRef !== lifecycle.second.engagementRef
  ) {
    throw new Error("Generated evidence does not match the lifecycle chain.");
  }
  const summary = aggregatePortfolioEvidence(events);
  const asset = requireCompoundingEvidence(
    summary,
    sourceVersion,
    promotedVersion,
  );
  const report = {
    ...summary,
    demonstration: {
      schemaVersion: "shape.p2p-compounding-proof.v1",
      evidenceClassification: "LEGACY_EVENT_AND_OPERATOR_ATTESTATION",
      validatedReuse: false,
      freshExecutionVerified: false,
      assetId: evaluationAssetId,
      activationDerivedReuse: true,
      distinctPods: asset.distinctPods,
      distinctEngagements: asset.distinctEngagements,
      promotedVersion,
      crossPodRediscoveryObserved:
        lifecycle.first.podAlias !== lifecycle.second.podAlias,
      nextEngagementRediscoveryObserved:
        lifecycle.first.engagementRef !== lifecycle.second.engagementRef,
      simulatedPodBoundary: true,
      independentlyAuthenticatedPods: false,
      customerIdentifiersIncluded: false,
      rawCustomerEvidenceIncluded: false,
      timelineCompressionClaimed: false,
      evidenceDigests: {
        proofAttestation: proof.digest,
        promotionRegression: regression.digest,
        publicationSummary: publication.digest,
        secondPodSummary: secondPod.digest,
      },
    },
  };
  if (options.output) {
    const output = resolve(options.output);
    await mkdir(dirname(output), { recursive: true });
    const serialized = `${canonicalizeJson(report)}\n`;
    try {
      await writeFile(output, serialized, {
        encoding: "utf8",
        flag: "wx",
      });
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      if ((await readFile(output, "utf8")) !== serialized) {
        throw new Error(
          "The existing compounding report contains different evidence.",
        );
      }
    }
  }
  return report;
}

async function main() {
  const eventDirectories = required(option("events"), "--events")
    .split(",")
    .filter(Boolean);
  const report = await reportP2PCompounding({
    eventDirectories,
    proofAttestation: required(
      option("proof-attestation"),
      "--proof-attestation",
    ),
    promotionRegression: required(
      option("promotion-regression"),
      "--promotion-regression",
    ),
    publicationSummary: required(
      option("publication-summary"),
      "--publication-summary",
    ),
    secondPodSummary: required(
      option("second-pod-summary"),
      "--second-pod-summary",
    ),
    output: option("output"),
  });
  process.stdout.write(
    `${JSON.stringify(
      {
        status: "LEGACY_LIFECYCLE_CHAIN_REPORTED",
        assetId: report.demonstration.assetId,
        promotedVersion: report.demonstration.promotedVersion,
        distinctPods: report.demonstration.distinctPods,
        distinctEngagements: report.demonstration.distinctEngagements,
        activationDerivedReuse: report.demonstration.activationDerivedReuse,
        simulatedPodBoundary: true,
        independentlyAuthenticatedPods: false,
        timelineCompressionClaimed: false,
      },
      null,
      2,
    )}\n`,
  );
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
