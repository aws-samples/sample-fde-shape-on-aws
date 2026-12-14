import { ShapeError } from "../errors.js";
import { digestTargetPaths, loadManifest } from "../manifest/index.js";
import { resolveVerifiedProof } from "../proof/verified.js";
import { assertBoundary } from "../privacy/index.js";
import { readFile } from "node:fs/promises";
import { canonicalizeJson } from "../canonical/index.js";
import { resolveInsideWithoutSymlinks } from "../paths.js";
import { assetRef, validateAssetSemantics } from "../asset/index.js";
import type { ShapeAsset } from "../types/index.js";

export interface ValidatedActivation {
  repoRoot: string;
  assetRef: string;
  planId: string;
  podAlias: string;
  engagementRef: string;
  attestationId: string;
  overlayPaths?: string[];
}

export async function reportValidatedReuse(
  activations: readonly ValidatedActivation[],
  context: {
    engagements: "SIMULATED" | "REAL";
    independentAdoptionVerified: boolean;
  },
) {
  const verified: Array<{
    assetRef: string;
    planId: string;
    podAlias: string;
    engagementRef: string;
    attestationId: string;
    sourceDigest: string;
    evidenceModes: string[];
  }> = [];
  for (const activation of activations) {
    const proof = await resolveVerifiedProof(
      activation.repoRoot,
      activation.attestationId,
    );
    const manifest = await loadManifest(activation.repoRoot);
    const entry = manifest.entries.find(
      (entry) =>
        entry.assetRef === activation.assetRef &&
        entry.planId === activation.planId,
    );
    const snapshot = JSON.parse(
      await readFile(
        await resolveInsideWithoutSymlinks(
          activation.repoRoot,
          `.shape/manifests/${proof.manifestRef.slice(7)}.json`,
        ),
        "utf8",
      ),
    );
    const recorded = snapshot.entries.find(
      (candidate: { assetRef: string; planId: string }) =>
        candidate.assetRef === activation.assetRef &&
        candidate.planId === activation.planId,
    );
    if (
      !entry ||
      !recorded ||
      recorded.sourceDigest !== entry.sourceDigest ||
      canonicalizeJson(recorded.targetPaths) !==
        canonicalizeJson(entry.targetPaths) ||
      proof.assetRef !== activation.assetRef ||
      proof.planId !== activation.planId ||
      proof.podAlias !== activation.podAlias ||
      proof.engagementRef !== activation.engagementRef ||
      proof.result !== "PROVEN" ||
      !proof.eligibleForPartnerEvidence ||
      proof.contentDigest !==
        (await digestTargetPaths(activation.repoRoot, entry.targetPaths)) ||
      proof.overlayDigest !==
        (await digestTargetPaths(
          activation.repoRoot,
          activation.overlayPaths ?? [],
        ))
    ) {
      throw new ShapeError(
        "E_NOT_ACTIVATED",
        "Validated reuse requires matching activation, current content and verified proof.",
      );
    }
    verified.push({
      assetRef: proof.assetRef,
      planId: proof.planId,
      podAlias: proof.podAlias,
      engagementRef: proof.engagementRef,
      attestationId: proof.attestationId,
      sourceDigest: entry.sourceDigest,
      evidenceModes: [
        ...new Set(proof.checks.map((check) => check.evidenceMode)),
      ].sort(),
    });
  }
  const refs = [...new Set(verified.map((entry) => entry.assetRef))].sort();
  const report = {
    schemaVersion: "shape.validated-reuse.v1",
    engagementContext: context.engagements,
    independentAdoptionVerified:
      context.engagements === "REAL" && context.independentAdoptionVerified,
    measuredDeliveryCompression: false,
    assets: refs.map((assetRef) => {
      const receipts = verified.filter((entry) => entry.assetRef === assetRef);
      const engagements = [
        ...new Set(receipts.map((entry) => entry.engagementRef)),
      ].sort();
      return {
        assetRef,
        validatedReuse: engagements.length > 1,
        distinctEngagements: engagements.length,
        distinctPods: new Set(receipts.map((entry) => entry.podAlias)).size,
        receipts,
      };
    }),
  };
  assertBoundary(report);
  return report;
}

/** Versioned improvement is distinct from reuse of one unchanged exact version. */
export async function reportValidatedLineageReuse(
  activations: readonly ValidatedActivation[],
  links: readonly { sourceAssetRef: string; promotedAsset: ShapeAsset }[],
  context: {
    engagements: "SIMULATED" | "REAL";
    independentAdoptionVerified: boolean;
  },
) {
  const verified = await reportValidatedReuse(activations, context);
  const lineages = links.map(({ sourceAssetRef, promotedAsset }) => {
    validateAssetSemantics(promotedAsset);
    const promotedAssetRef = assetRef(promotedAsset);
    if (
      promotedAsset.publicationState !== "PUBLISHED" ||
      !promotedAsset.lineage.derivedFrom.includes(sourceAssetRef) ||
      sourceAssetRef === promotedAssetRef
    )
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "Lineage reuse requires a published, distinct descendant and an explicit source reference.",
      );
    const source = verified.assets.find(
      (entry) => entry.assetRef === sourceAssetRef,
    );
    const promoted = verified.assets.find(
      (entry) => entry.assetRef === promotedAssetRef,
    );
    if (
      promoted?.receipts.some(
        (receipt) => receipt.sourceDigest !== promotedAsset.source.digest,
      )
    )
      throw new ShapeError(
        "E_DIGEST_MISMATCH",
        "Promoted metadata does not match the activated immutable source.",
      );
    const separated = source?.receipts.some((before) =>
      promoted?.receipts.some(
        (after) =>
          before.engagementRef !== after.engagementRef &&
          before.attestationId !== after.attestationId,
      ),
    );
    return {
      sourceAssetRef,
      promotedAssetRef,
      validatedReuse: separated === true,
      sourceReceipts: source?.receipts ?? [],
      promotedReceipts: promoted?.receipts ?? [],
    };
  });
  const report = {
    schemaVersion: "shape.validated-lineage-reuse.v1",
    engagementContext: context.engagements,
    independentAdoptionVerified: verified.independentAdoptionVerified,
    measuredDeliveryCompression: false,
    lineages,
  };
  assertBoundary(report);
  return report;
}
