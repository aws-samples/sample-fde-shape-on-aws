import { canonicalizeJson } from "../canonical/index.js";
import { ShapeError } from "../errors.js";
import { assertPartnerLifecycleEvent } from "../events/index.js";
import { assertBoundary } from "../privacy/index.js";
import type { PartnerLifecycleEvent } from "../types/index.js";

export * from "./store.js";
export * from "./validated.js";
export * from "./export.js";

export interface PortfolioEvidenceVersionSummary {
  version: string;
  lifecycle: {
    discovered: number;
    retrieved: number;
    activated: number;
    promoted: number;
    rediscovered: number;
  };
  proof: {
    proven: number;
    notProven: number;
    ineligible: number;
  };
  distinctPods: number;
  distinctEngagements: number;
  reused: boolean;
}

export interface PortfolioEvidenceAssetSummary {
  assetId: string;
  lifecycle: PortfolioEvidenceVersionSummary["lifecycle"];
  proof: PortfolioEvidenceVersionSummary["proof"];
  distinctPods: number;
  distinctEngagements: number;
  reused: boolean;
  versions: PortfolioEvidenceVersionSummary[];
}

export interface PortfolioEvidenceSummary {
  schemaVersion: "shape.portfolio-evidence.v1";
  assets: PortfolioEvidenceAssetSummary[];
}

interface MutableCounts {
  discovered: number;
  retrieved: number;
  activated: number;
  promoted: number;
  rediscovered: number;
  proven: number;
  notProven: number;
  ineligible: number;
  pods: Set<string>;
  engagements: Set<string>;
}

interface MutableAsset extends MutableCounts {
  versions: Map<string, MutableCounts>;
}

const ASSET_REF =
  /^(?<assetId>[a-z0-9][a-z0-9.-]*)@(?<version>\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

function counts(): MutableCounts {
  return {
    discovered: 0,
    retrieved: 0,
    activated: 0,
    promoted: 0,
    rediscovered: 0,
    proven: 0,
    notProven: 0,
    ineligible: 0,
    pods: new Set(),
    engagements: new Set(),
  };
}

function recordEvent(
  target: MutableCounts,
  event: PartnerLifecycleEvent,
): void {
  switch (event.eventType) {
    case "SHAPE.AssetDiscovered":
      target.discovered += 1;
      break;
    case "SHAPE.AssetFetched":
      target.retrieved += 1;
      break;
    case "SHAPE.AssetActivated":
      target.activated += 1;
      target.pods.add(event.podAlias);
      target.engagements.add(event.engagementRef);
      break;
    case "SHAPE.AssetPromoted":
      target.promoted += 1;
      break;
    case "SHAPE.AssetRediscovered":
      target.rediscovered += 1;
      break;
    case "SHAPE.AssetProven":
      if (event.proofResult === "PROVEN") target.proven += 1;
      if (event.proofResult === "NOT_PROVEN") target.notProven += 1;
      if (event.proofResult === "INELIGIBLE") target.ineligible += 1;
      break;
  }
}

function lifecycle(target: MutableCounts) {
  return {
    discovered: target.discovered,
    retrieved: target.retrieved,
    activated: target.activated,
    promoted: target.promoted,
    rediscovered: target.rediscovered,
  };
}

function proof(target: MutableCounts) {
  return {
    proven: target.proven,
    notProven: target.notProven,
    ineligible: target.ineligible,
  };
}

function isReused(target: MutableCounts): boolean {
  return (
    target.activated > 0 &&
    (target.engagements.size > 1 || target.pods.size > 1)
  );
}

export function aggregatePortfolioEvidence(
  events: readonly PartnerLifecycleEvent[],
): PortfolioEvidenceSummary {
  const assets = new Map<string, MutableAsset>();
  const eventBodies = new Map<string, string>();

  for (const event of events) {
    assertBoundary(event, { partnerEvent: true });
    const serialized = canonicalizeJson(event);
    const previous = eventBodies.get(event.eventId);
    if (previous !== undefined) {
      if (previous !== serialized) {
        throw new ShapeError(
          "E_CONFLICT",
          "One evidence event ID identifies multiple event bodies.",
        );
      }
      continue;
    }
    assertPartnerLifecycleEvent(event);
    eventBodies.set(event.eventId, serialized);

    const parsed = ASSET_REF.exec(event.assetRef)?.groups;
    if (!parsed) {
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "Evidence asset references must contain a stable asset ID and exact semantic version.",
      );
    }
    const assetId = parsed.assetId!;
    const version = parsed.version!;
    const asset = assets.get(assetId) ?? {
      ...counts(),
      versions: new Map<string, MutableCounts>(),
    };
    const versionCounts = asset.versions.get(version) ?? counts();
    recordEvent(asset, event);
    recordEvent(versionCounts, event);
    asset.versions.set(version, versionCounts);
    assets.set(assetId, asset);
  }

  const summary: PortfolioEvidenceSummary = {
    schemaVersion: "shape.portfolio-evidence.v1",
    assets: [...assets.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([assetId, asset]) => ({
        assetId,
        lifecycle: lifecycle(asset),
        proof: proof(asset),
        distinctPods: asset.pods.size,
        distinctEngagements: asset.engagements.size,
        reused: isReused(asset),
        versions: [...asset.versions.entries()]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([version, versionCounts]) => ({
            version,
            lifecycle: lifecycle(versionCounts),
            proof: proof(versionCounts),
            distinctPods: versionCounts.pods.size,
            distinctEngagements: versionCounts.engagements.size,
            reused: isReused(versionCounts),
          })),
      })),
  };
  assertBoundary(summary, { partnerEvent: true });
  return summary;
}
