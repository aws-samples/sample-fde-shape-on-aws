import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { canonicalizeJson } from "../canonical/index.js";
import { sha256Canonical } from "../digest/index.js";
import { ShapeError } from "../errors.js";
import { digestTargetPaths, loadManifest } from "../manifest/index.js";
import { resolveInsideWithoutSymlinks } from "../paths.js";
import { assertNoCredentials } from "../privacy/index.js";
import { assertRuntimeSchema } from "../schema/runtime.js";

export interface AdaptationRecord {
  schemaVersion: "shape.adaptation.v1";
  adaptationId: string;
  assetRef: string;
  planId: string;
  baseSourceDigest: string;
  baseActivatedDigest: string;
  adaptedDigest: string;
  targetPaths: string[];
  rationale: string;
  approvedByAlias: string;
  approvedAt: string;
  scope: "CUSTOMER_LOCAL" | "PARTNER_REUSABLE_CANDIDATE";
  stagedConflictsResolved: boolean;
}

export interface RecordAdaptationOptions {
  repoRoot: string;
  assetRef: string;
  planId: string;
  rationale: string;
  approvedByAlias: string;
  approvedAt: string;
  scope: AdaptationRecord["scope"];
  confirm: true;
  resolveStagedConflicts?: true;
}

export async function recordAdaptation(
  options: RecordAdaptationOptions,
): Promise<AdaptationRecord> {
  if (
    options.confirm !== true ||
    options.rationale.trim().length < 10 ||
    !options.approvedByAlias.trim()
  ) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "Adaptation requires approval and a meaningful rationale.",
    );
  }
  const entries = (await loadManifest(options.repoRoot)).entries.filter(
    (entry) =>
      entry.assetRef === options.assetRef && entry.planId === options.planId,
  );
  if (
    entries.length !== 1 ||
    (entries[0]!.state === "CONFLICT_STAGED" &&
      options.resolveStagedConflicts !== true) ||
    entries[0]!.digestVerification.status !== "VERIFIED"
  ) {
    throw new ShapeError(
      "E_NOT_ACTIVATED",
      "Adaptation requires one verified, activated base. Resolve staged conflicts first.",
    );
  }
  const entry = entries[0]!;
  for (const path of entry.targetPaths)
    await resolveInsideWithoutSymlinks(options.repoRoot, path);
  const adaptedDigest = await digestTargetPaths(
    options.repoRoot,
    entry.targetPaths,
  );
  if (
    adaptedDigest === entry.currentDigest &&
    entry.state !== "CONFLICT_STAGED"
  )
    throw new ShapeError("E_CONFLICT", "No source adaptation was detected.");
  const body: Omit<AdaptationRecord, "adaptationId"> = {
    schemaVersion: "shape.adaptation.v1",
    assetRef: options.assetRef,
    planId: options.planId,
    baseSourceDigest: entry.sourceDigest,
    baseActivatedDigest: entry.currentDigest,
    adaptedDigest,
    targetPaths: [...entry.targetPaths].sort(),
    rationale: options.rationale,
    approvedByAlias: options.approvedByAlias,
    approvedAt: options.approvedAt,
    scope: options.scope,
    stagedConflictsResolved: entry.state === "CONFLICT_STAGED",
  };
  assertNoCredentials(body);
  const record = { ...body, adaptationId: sha256Canonical(body) };
  await assertRuntimeSchema("shape.adaptation.v1", record);
  const absolute = await resolveInsideWithoutSymlinks(
    options.repoRoot,
    `.shape/adaptations/${record.adaptationId.slice(7)}.json`,
    { allowMissing: true },
  );
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, `${canonicalizeJson(record)}\n`, {
    flag: "wx",
    mode: 0o600,
  }).catch(async (error: NodeJS.ErrnoException) => {
    if (
      error.code !== "EEXIST" ||
      (await readFile(absolute, "utf8")) !== `${canonicalizeJson(record)}\n`
    )
      throw error;
  });
  return record;
}

export async function resolveAdaptation(
  repoRoot: string,
  adaptationId: string,
): Promise<AdaptationRecord> {
  if (!/^sha256:[a-f0-9]{64}$/.test(adaptationId))
    throw new ShapeError("E_SCHEMA_INVALID", "Invalid adaptation reference.");
  const absolute = await resolveInsideWithoutSymlinks(
    repoRoot,
    `.shape/adaptations/${adaptationId.slice(7)}.json`,
  );
  const record = JSON.parse(
    await readFile(absolute, "utf8"),
  ) as AdaptationRecord;
  await assertRuntimeSchema("shape.adaptation.v1", record);
  const { adaptationId: recordedId, ...body } = record;
  if (
    record.schemaVersion !== "shape.adaptation.v1" ||
    recordedId !== adaptationId ||
    sha256Canonical(body) !== adaptationId
  ) {
    throw new ShapeError(
      "E_DIGEST_MISMATCH",
      "Adaptation record integrity failed.",
    );
  }
  return record;
}
