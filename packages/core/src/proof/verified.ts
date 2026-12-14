import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { resolveAdaptation } from "../adaptation/index.js";
import { canonicalizeJson } from "../canonical/index.js";
import { sha256Bytes, sha256Canonical } from "../digest/index.js";
import { ShapeError } from "../errors.js";
import { digestTargetPaths, loadManifest } from "../manifest/index.js";
import { resolveInsideWithoutSymlinks } from "../paths.js";
import { assertBoundary } from "../privacy/index.js";
import { assertRuntimeSchema } from "../schema/runtime.js";

export type EvidenceMode = "LOCAL_DETERMINISTIC" | "LIVE_AWS" | "RECORDED";

export interface GateContext {
  repoRoot: string;
  assetRef: string;
  planId: string;
  runId: string;
  contentDigest: string;
  overlayDigest: string;
}

export interface GateAdapter {
  id: string;
  version: string;
  evidenceMode: EvidenceMode;
  execute(context: Readonly<GateContext>): Promise<{
    outcome: "PASS" | "FAIL" | "NOT_RUN";
    evidence: Uint8Array;
  }>;
}

/** Adapters are explicitly installed trusted code, never request-supplied PASS fields. */
export class GateRegistry {
  private readonly adapters = new Map<string, GateAdapter>();
  readonly mandatoryGateIds: readonly string[];
  constructor(
    adapters: readonly GateAdapter[],
    mandatoryGateIds = adapters.map((adapter) => adapter.id),
  ) {
    for (const adapter of adapters) {
      if (
        this.adapters.has(adapter.id) ||
        !/^[a-z][a-z0-9.-]*$/.test(adapter.id) ||
        !/^\d+\.\d+\.\d+$/.test(adapter.version) ||
        !["LOCAL_DETERMINISTIC", "LIVE_AWS", "RECORDED"].includes(
          adapter.evidenceMode,
        )
      ) {
        throw new ShapeError(
          "E_SCHEMA_INVALID",
          "Gate adapters require unique IDs, explicit versions and evidence modes.",
        );
      }
      this.adapters.set(adapter.id, adapter);
    }
    if (
      !mandatoryGateIds.length ||
      mandatoryGateIds.some((id) => !this.adapters.has(id))
    )
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "A gate policy must identify installed mandatory adapters.",
      );
    this.mandatoryGateIds = Object.freeze(
      [...new Set(mandatoryGateIds)].sort(),
    );
  }
  resolve(id: string): GateAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter)
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "A selected gate adapter is not installed.",
        { adapterId: id },
      );
    return adapter;
  }
}

export interface VerifiedProof {
  schemaVersion: "shape.proof-attestation.v2";
  attestationId: string;
  assetRef: string;
  planId: string;
  manifestRef: string;
  contentDigest: string;
  overlayDigest: string;
  adaptationRef?: string;
  runId: string;
  podAlias: string;
  engagementRef: string;
  assessedAt: string;
  result: "NOT_PROVEN" | "PROVEN";
  eligibleForPartnerEvidence: boolean;
  checks: Array<{
    adapterId: string;
    adapterVersion: string;
    evidenceMode: EvidenceMode;
    required: boolean;
    outcome: "PASS" | "FAIL" | "NOT_RUN";
    evidenceRef: string;
  }>;
}

export interface ExecuteVerifiedProofOptions {
  repoRoot: string;
  assetRef: string;
  planId: string;
  runId: string;
  podAlias: string;
  engagementRef: string;
  assessedAt: string;
  overlayPaths?: string[];
  adaptationRef?: string;
  gates: Array<{ adapterId: string; required: boolean }>;
}

async function immutableLocalWrite(
  repoRoot: string,
  path: string,
  bytes: Uint8Array | string,
): Promise<void> {
  const absolute = await resolveInsideWithoutSymlinks(repoRoot, path, {
    allowMissing: true,
  });
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, bytes, { flag: "wx", mode: 0o600 }).catch(
    async (error: NodeJS.ErrnoException) => {
      if (
        error.code !== "EEXIST" ||
        sha256Bytes(await readFile(absolute)) !== sha256Bytes(bytes)
      )
        throw error;
    },
  );
}

async function resolveContent(options: ExecuteVerifiedProofOptions): Promise<{
  manifestRef: string;
  contentDigest: string;
  overlayDigest: string;
}> {
  const manifest = await loadManifest(options.repoRoot);
  const entries = manifest.entries.filter(
    (entry) =>
      entry.assetRef === options.assetRef && entry.planId === options.planId,
  );
  if (entries.length !== 1)
    throw new ShapeError(
      "E_NOT_ACTIVATED",
      "Proof requires one exact activated asset and plan.",
    );
  const entry = entries[0]!;
  if (
    (entry.state === "CONFLICT_STAGED" && !options.adaptationRef) ||
    entry.digestVerification.status !== "VERIFIED" ||
    !entry.targetPaths.length
  )
    throw new ShapeError(
      "E_NOT_ACTIVATED",
      "Proof requires verified activated material.",
    );
  for (const path of [...entry.targetPaths, ...(options.overlayPaths ?? [])])
    await resolveInsideWithoutSymlinks(options.repoRoot, path);
  const contentDigest = await digestTargetPaths(
    options.repoRoot,
    entry.targetPaths,
  );
  if (options.adaptationRef) {
    const adaptation = await resolveAdaptation(
      options.repoRoot,
      options.adaptationRef,
    );
    if (
      adaptation.assetRef !== options.assetRef ||
      adaptation.planId !== options.planId ||
      adaptation.baseSourceDigest !== entry.sourceDigest ||
      adaptation.baseActivatedDigest !== entry.currentDigest ||
      adaptation.adaptedDigest !== contentDigest ||
      (entry.state === "CONFLICT_STAGED" &&
        adaptation.stagedConflictsResolved !== true) ||
      canonicalizeJson(adaptation.targetPaths) !==
        canonicalizeJson([...entry.targetPaths].sort())
    ) {
      throw new ShapeError(
        "E_DIGEST_MISMATCH",
        "The approved adaptation does not identify the current activated content.",
      );
    }
  } else if (
    entry.state === "CUSTOMER_MODIFIED" ||
    contentDigest !== entry.currentDigest
  ) {
    throw new ShapeError(
      "E_NOT_ACTIVATED",
      "Modified source requires explicit adaptation approval and revalidation.",
    );
  }
  return {
    manifestRef: sha256Canonical(manifest),
    contentDigest,
    overlayDigest: await digestTargetPaths(
      options.repoRoot,
      options.overlayPaths ?? [],
    ),
  };
}

export async function executeVerifiedProof(
  options: ExecuteVerifiedProofOptions,
  registry: GateRegistry,
): Promise<VerifiedProof> {
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(options.runId) ||
    !options.gates.some((gate) => gate.required) ||
    new Set(options.gates.map((gate) => gate.adapterId)).size !==
      options.gates.length
  ) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "Verified proof requires a safe run ID and distinct gates with at least one mandatory gate.",
    );
  }
  if (
    registry.mandatoryGateIds.some(
      (id) =>
        !options.gates.some((gate) => gate.adapterId === id && gate.required),
    )
  )
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "The request omitted or downgraded a mandatory policy gate.",
    );
  const binding = await resolveContent(options);
  const manifest = await loadManifest(options.repoRoot);
  await immutableLocalWrite(
    options.repoRoot,
    `.shape/manifests/${binding.manifestRef.slice(7)}.json`,
    `${canonicalizeJson(manifest)}\n`,
  );
  const context = Object.freeze({
    repoRoot: options.repoRoot,
    assetRef: options.assetRef,
    planId: options.planId,
    runId: options.runId,
    contentDigest: binding.contentDigest,
    overlayDigest: binding.overlayDigest,
  });
  const checks: VerifiedProof["checks"] = [];
  for (const gate of [...options.gates].sort((a, b) =>
    a.adapterId.localeCompare(b.adapterId),
  )) {
    const adapter = registry.resolve(gate.adapterId);
    const execution = await adapter.execute(context);
    if (
      !["PASS", "FAIL", "NOT_RUN"].includes(execution.outcome) ||
      !(execution.evidence instanceof Uint8Array) ||
      execution.evidence.byteLength === 0
    ) {
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "A gate returned invalid or absent execution evidence.",
      );
    }
    const evidenceRef = sha256Bytes(execution.evidence);
    await immutableLocalWrite(
      options.repoRoot,
      `.shape/evidence/${evidenceRef.slice(7)}.bin`,
      execution.evidence,
    );
    checks.push({
      adapterId: adapter.id,
      adapterVersion: adapter.version,
      evidenceMode: adapter.evidenceMode,
      required: gate.required,
      outcome: execution.outcome,
      evidenceRef,
    });
  }
  if (
    canonicalizeJson(await resolveContent(options)) !==
    canonicalizeJson(binding)
  )
    throw new ShapeError(
      "E_DIGEST_MISMATCH",
      "Activated content or configuration changed while gates ran.",
    );
  const proven = checks
    .filter((check) => check.required)
    .every(
      (check) => check.outcome === "PASS" && check.evidenceMode !== "RECORDED",
    );
  const body: Omit<VerifiedProof, "attestationId"> = {
    schemaVersion: "shape.proof-attestation.v2",
    assetRef: options.assetRef,
    planId: options.planId,
    ...binding,
    ...(options.adaptationRef ? { adaptationRef: options.adaptationRef } : {}),
    runId: options.runId,
    podAlias: options.podAlias,
    engagementRef: options.engagementRef,
    assessedAt: options.assessedAt,
    result: proven ? "PROVEN" : "NOT_PROVEN",
    eligibleForPartnerEvidence: proven,
    checks,
  };
  const proof = { ...body, attestationId: sha256Canonical(body) };
  await assertRuntimeSchema("shape.proof-attestation.v2", proof);
  assertBoundary(proof);
  await immutableLocalWrite(
    options.repoRoot,
    `.shape/proofs/${proof.attestationId.slice(7)}.json`,
    `${canonicalizeJson(proof)}\n`,
  );
  return proof;
}

/** Resolve actual evidence, not just a syntactically valid digest. Historical v1 proofs are not upgraded. */
export async function resolveVerifiedProof(
  repoRoot: string,
  attestationId: string,
): Promise<VerifiedProof> {
  if (!/^sha256:[a-f0-9]{64}$/.test(attestationId))
    throw new ShapeError("E_SCHEMA_INVALID", "Invalid proof reference.");
  const path = await resolveInsideWithoutSymlinks(
    repoRoot,
    `.shape/proofs/${attestationId.slice(7)}.json`,
  );
  const proof = JSON.parse(await readFile(path, "utf8")) as VerifiedProof;
  await assertRuntimeSchema("shape.proof-attestation.v2", proof);
  const { attestationId: recordedId, ...body } = proof;
  if (
    proof.schemaVersion !== "shape.proof-attestation.v2" ||
    recordedId !== attestationId ||
    sha256Canonical(body) !== attestationId ||
    !proof.checks.some((check) => check.required)
  )
    throw new ShapeError(
      "E_DIGEST_MISMATCH",
      "Verified proof integrity failed.",
    );
  assertBoundary(proof);
  const manifestPath = await resolveInsideWithoutSymlinks(
    repoRoot,
    `.shape/manifests/${proof.manifestRef.slice(7)}.json`,
  );
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (
    sha256Canonical(manifest) !== proof.manifestRef ||
    !manifest.entries?.some(
      (entry: { assetRef: string; planId: string }) =>
        entry.assetRef === proof.assetRef && entry.planId === proof.planId,
    )
  )
    throw new ShapeError(
      "E_DIGEST_MISMATCH",
      "Proof activation snapshot integrity failed.",
    );
  for (const check of proof.checks) {
    if (!/^sha256:[a-f0-9]{64}$/.test(check.evidenceRef))
      throw new ShapeError("E_SCHEMA_INVALID", "Invalid evidence reference.");
    const evidence = await resolveInsideWithoutSymlinks(
      repoRoot,
      `.shape/evidence/${check.evidenceRef.slice(7)}.bin`,
    );
    if (sha256Bytes(await readFile(evidence)) !== check.evidenceRef)
      throw new ShapeError(
        "E_DIGEST_MISMATCH",
        "Execution evidence integrity failed.",
      );
  }
  const proven = proof.checks
    .filter((check) => check.required)
    .every(
      (check) => check.outcome === "PASS" && check.evidenceMode !== "RECORDED",
    );
  if (
    (proof.result === "PROVEN") !== proven ||
    proof.eligibleForPartnerEvidence !== proven
  )
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "Proof outcome contradicts gate outcomes.",
    );
  return proof;
}
