import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { canonicalizeJson } from "../canonical/index.js";
import { assertSha256Digest, sha256Canonical } from "../digest/index.js";
import { ShapeError } from "../errors.js";
import { UUID_NAMESPACE_URL, uuidV5 } from "../ids/index.js";
import { digestTargetPaths, loadManifest } from "../manifest/index.js";
import { resolveInside, resolveInsideWithoutSymlinks } from "../paths.js";
import { assertBoundary } from "../privacy/index.js";
import type {
  ActivationManifestEntry,
  ProofAttestation,
} from "../types/index.js";

export * from "./verified.js";

export interface ProofCheckInput {
  checkId: string;
  checkType: ProofAttestation["checks"][number]["checkType"];
  required: boolean;
  outcome: ProofAttestation["checks"][number]["outcome"];
  evidenceRef: string;
  metricAlias?: string;
  observedValue?: number;
  threshold?: number;
}

export interface RecordProofOptions {
  repoRoot: string;
  assetRef: string;
  planId: string;
  podAlias: string;
  engagementRef: string;
  assessedAt: string;
  checks: ProofCheckInput[];
}

async function assertEntryIsProofEligible(
  repoRoot: string,
  entry: ActivationManifestEntry,
): Promise<void> {
  if (entry.state === "CONFLICT_STAGED") {
    throw new ShapeError(
      "E_NOT_ACTIVATED",
      "Proof cannot be recorded for conflict-staged activation material.",
      { assetRef: entry.assetRef, planId: entry.planId },
    );
  }
  if (entry.targetPaths.length === 0) {
    throw new ShapeError(
      "E_NOT_ACTIVATED",
      "Proof cannot be recorded when activated material is missing.",
      { assetRef: entry.assetRef, planId: entry.planId },
    );
  }
  for (const path of entry.targetPaths) {
    await resolveInsideWithoutSymlinks(repoRoot, path).catch(() => {
      throw new ShapeError(
        "E_NOT_ACTIVATED",
        "Proof cannot be recorded when activated material cannot be verified.",
        { assetRef: entry.assetRef, planId: entry.planId },
      );
    });
  }

  const currentDigest = await digestTargetPaths(
    repoRoot,
    entry.targetPaths,
  ).catch(() => {
    throw new ShapeError(
      "E_NOT_ACTIVATED",
      "Proof cannot be recorded when activated material cannot be verified.",
      { assetRef: entry.assetRef, planId: entry.planId },
    );
  });
  if (
    entry.state === "CUSTOMER_MODIFIED" ||
    currentDigest !== entry.currentDigest
  ) {
    throw new ShapeError(
      "E_NOT_ACTIVATED",
      "Proof cannot be recorded after customer modification of activated material.",
      { assetRef: entry.assetRef, planId: entry.planId },
    );
  }
}

export async function recordProof(
  options: RecordProofOptions,
): Promise<ProofAttestation> {
  if (options.checks.length === 0) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "A proof attestation requires at least one explicit check.",
    );
  }
  const manifest = await loadManifest(options.repoRoot);
  const entries = manifest.entries.filter(
    (entry) =>
      entry.assetRef === options.assetRef && entry.planId === options.planId,
  );
  if (entries.length === 0) {
    throw new ShapeError(
      "E_NOT_ACTIVATED",
      "Proof cannot be recorded before the exact asset version is activated.",
      { assetRef: options.assetRef },
    );
  }
  for (const entry of entries) {
    await assertEntryIsProofEligible(options.repoRoot, entry);
  }

  for (const check of options.checks) {
    assertSha256Digest(check.evidenceRef);
    for (const value of [check.observedValue, check.threshold]) {
      if (value !== undefined && !Number.isFinite(value)) {
        throw new ShapeError(
          "E_SCHEMA_INVALID",
          "Proof metrics must be finite numbers.",
        );
      }
    }
  }

  const overrideUsed = entries.some(
    (entry) => entry.digestVerification.status === "OVERRIDDEN",
  );
  // v1 is an operator attestation, not verification of executed checks.
  // Historical records remain readable; use executeVerifiedProof for v2.
  const result: ProofAttestation["result"] = overrideUsed
    ? "INELIGIBLE"
    : "NOT_PROVEN";
  const body = {
    schemaVersion: "shape.proof-attestation.v1" as const,
    assetRef: options.assetRef,
    planId: options.planId,
    manifestRef: sha256Canonical(manifest),
    podAlias: options.podAlias,
    engagementRef: options.engagementRef,
    assessedAt: options.assessedAt,
    result,
    eligibleForPartnerEvidence: false,
    checks: [...options.checks].sort((left, right) =>
      left.checkId.localeCompare(right.checkId),
    ),
    integrity: { overrideUsed },
    evidenceBoundary: {
      rawEvidenceIncluded: false as const,
      customerIdentifiersIncluded: false as const,
      promptsIncluded: false as const,
      tracesIncluded: false as const,
    },
  };
  const attestation: ProofAttestation = {
    attestationId: uuidV5(canonicalizeJson(body), UUID_NAMESPACE_URL),
    ...body,
  };
  assertBoundary(attestation);

  const path = `.shape/proofs/${attestation.attestationId}.json`;
  const absolute = resolveInside(options.repoRoot, path);
  await mkdir(dirname(absolute), { recursive: true });
  const serialized = `${canonicalizeJson(attestation)}\n`;
  if (existsSync(absolute)) {
    if ((await readFile(absolute, "utf8")) !== serialized) {
      throw new ShapeError(
        "E_CONFLICT",
        "The deterministic proof path already contains different content.",
        { path },
      );
    }
  } else {
    await writeFile(absolute, serialized, { encoding: "utf8", flag: "wx" });
  }
  return attestation;
}
