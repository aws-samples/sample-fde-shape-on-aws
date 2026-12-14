import { constants, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  open,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname } from "node:path";

import { assetRef, validateAssetSemantics } from "../asset/index.js";
import { sha256File, type Sha256Digest } from "../digest/index.js";
import { ShapeError } from "../errors.js";
import {
  appendManifestEntries,
  digestTargetPaths,
  loadManifest,
  MANIFEST_PATH,
} from "../manifest/index.js";
import { resolveInsideWithoutSymlinks } from "../paths.js";
import { assertActivationPlanIntegrity, recipeRef } from "../plan/index.js";
import { buildArtifactBundle } from "../portfolio/index.js";
import type { ArtifactResourceLimits } from "../limits.js";
import type {
  ActivationManifestEntry,
  ActivationPlan,
  ActivationRecipe,
  ApplyResult,
  ForceDigestOverride,
  SelectedAsset,
} from "../types/index.js";

export interface ApplyActivationOptions {
  repoRoot: string;
  plan: ActivationPlan;
  recipe: ActivationRecipe;
  selectedAssets: SelectedAsset[];
  confirm: true;
  activatedAt: string;
  actorAlias: string;
  executionMode: "AUTOMATION" | "INTERACTIVE";
  force?: ForceDigestOverride;
}

interface IntegrityResult {
  expected: string;
  observed: Sha256Digest;
  overridden: boolean;
}

function validateForce(options: ApplyActivationOptions): void {
  if (!options.force) return;
  if (
    options.executionMode !== "INTERACTIVE" ||
    options.force.interactive !== true
  ) {
    throw new ShapeError(
      "E_FORCE_NOT_INTERACTIVE",
      "Digest overrides are allowed only in an explicit interactive execution.",
    );
  }
  if (options.force.reason.trim().length < 10) {
    throw new ShapeError(
      "E_FORCE_REASON_REQUIRED",
      "A digest override requires a meaningful local reason.",
    );
  }
}

async function verifyArtifacts(
  options: ApplyActivationOptions,
  configuredLimits: Partial<ArtifactResourceLimits> = {},
): Promise<Map<string, IntegrityResult>> {
  validateForce(options);
  const results = new Map<string, IntegrityResult>();
  for (const selected of options.selectedAssets) {
    validateAssetSemantics(selected.asset);
    if (selected.asset.publicationState !== "PUBLISHED")
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "Only published assets may be activated.",
      );
    const ref = assetRef(selected.asset);
    const observed = (
      await buildArtifactBundle(selected.artifactRoot, configuredLimits)
    ).digest;
    const expected = selected.asset.source.digest;
    const overridden = observed !== expected;
    if (overridden && !options.force) {
      throw new ShapeError(
        "E_DIGEST_MISMATCH",
        "The resolved asset bytes do not match the catalog digest.",
        { assetRef: ref, expected, observed },
      );
    }
    results.set(ref, { expected, observed, overridden });
  }
  return results;
}

async function copyExclusive(source: string, target: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  await copyFile(source, target, constants.COPYFILE_EXCL);
}

async function stageFile(
  repoRoot: string,
  planId: string,
  sourceAbsolute: string,
  targetPath: string,
): Promise<string> {
  const stagedPath = `.shape/staging/${planId}/${targetPath}`;
  const stagedAbsolute = await resolveInsideWithoutSymlinks(
    repoRoot,
    stagedPath,
    { allowMissing: true },
  );
  if (existsSync(stagedAbsolute)) {
    const [existing, incoming] = await Promise.all([
      sha256File(stagedAbsolute),
      sha256File(sourceAbsolute),
    ]);
    if (existing !== incoming) {
      throw new ShapeError(
        "E_CONFLICT",
        "The staging path already contains different content.",
        { path: stagedPath },
      );
    }
    return stagedPath;
  }
  await copyExclusive(sourceAbsolute, stagedAbsolute);
  return stagedPath;
}

async function applyActivationUnlocked(
  options: ApplyActivationOptions,
  onPrepareManifest?: (path: string, digest: string) => Promise<void>,
  configuredLimits: Partial<ArtifactResourceLimits> = {},
): Promise<ApplyResult> {
  assertActivationPlanIntegrity(options.plan);
  if (options.confirm !== true) {
    throw new ShapeError(
      "E_CONFLICT",
      "Activation requires an explicit confirmation.",
    );
  }
  if (options.plan.recipeRef !== recipeRef(options.recipe)) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "The activation plan and recipe versions do not match.",
    );
  }

  const integrity = await verifyArtifacts(options, configuredLimits);
  const selected = new Map(
    options.selectedAssets.map((entry) => [assetRef(entry.asset), entry]),
  );
  const written: string[] = [];
  const staged: string[] = [];
  const reused: string[] = [];
  const skipped: ApplyResult["skipped"] = [];
  const touchedByAsset = new Map<
    string,
    { targets: Set<string>; staged: boolean }
  >();

  for (const action of options.plan.actions) {
    if (
      action.classification === "CUSTOMER_INPUT_REQUIRED" ||
      action.classification === "UNSUPPORTED"
    ) {
      skipped.push({
        targetPath: action.targetPath,
        reason: action.rationale,
      });
      continue;
    }

    const asset = selected.get(action.assetRef);
    if (!asset) {
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "The plan references an asset that was not supplied for activation.",
        { assetRef: action.assetRef },
      );
    }
    const sourceAbsolute = await resolveInsideWithoutSymlinks(
      asset.artifactRoot,
      action.sourcePath,
    );
    const targetAbsolute = await resolveInsideWithoutSymlinks(
      options.repoRoot,
      action.targetPath,
      { allowMissing: true },
    );
    if (!existsSync(sourceAbsolute)) {
      throw new ShapeError(
        "E_DIGEST_MISMATCH",
        "A planned source file is no longer present.",
        { assetRef: action.assetRef, path: action.sourcePath },
      );
    }
    const observedFileDigest = await sha256File(sourceAbsolute);
    if (observedFileDigest !== action.sourceDigest && !options.force) {
      throw new ShapeError(
        "E_DIGEST_MISMATCH",
        "A planned source file changed after the plan was generated.",
        { assetRef: action.assetRef, path: action.sourcePath },
      );
    }

    if (action.classification === "ADD_NEW") {
      const touched = touchedByAsset.get(action.assetRef) ?? {
        targets: new Set<string>(),
        staged: false,
      };
      touched.targets.add(action.targetPath);
      touchedByAsset.set(action.assetRef, touched);
      if (
        existsSync(targetAbsolute) &&
        (await sha256File(targetAbsolute)) === observedFileDigest
      ) {
        reused.push(action.targetPath);
      } else if (existsSync(targetAbsolute)) {
        staged.push(
          await stageFile(
            options.repoRoot,
            options.plan.planId,
            sourceAbsolute,
            action.targetPath,
          ),
        );
        touched.staged = true;
      } else {
        await copyExclusive(sourceAbsolute, targetAbsolute);
        written.push(action.targetPath);
      }
    } else if (
      action.classification === "CONFIGURE_EXISTING" ||
      action.classification === "REVIEW_CONFLICT"
    ) {
      const touched = touchedByAsset.get(action.assetRef) ?? {
        targets: new Set<string>(),
        staged: false,
      };
      touched.targets.add(action.targetPath);
      touchedByAsset.set(action.assetRef, touched);
      staged.push(
        await stageFile(
          options.repoRoot,
          options.plan.planId,
          sourceAbsolute,
          action.targetPath,
        ),
      );
      touched.staged = true;
    } else if (action.classification === "REUSE_EXISTING") {
      const touched = touchedByAsset.get(action.assetRef) ?? {
        targets: new Set<string>(),
        staged: false,
      };
      touched.targets.add(action.targetPath);
      touchedByAsset.set(action.assetRef, touched);
      if (
        !existsSync(targetAbsolute) ||
        (await sha256File(targetAbsolute)) !== observedFileDigest
      ) {
        staged.push(
          await stageFile(
            options.repoRoot,
            options.plan.planId,
            sourceAbsolute,
            action.targetPath,
          ),
        );
        touched.staged = true;
      } else {
        reused.push(action.targetPath);
      }
    }
  }

  const manifestEntries: ActivationManifestEntry[] = [];
  for (const [ref, touched] of [...touchedByAsset.entries()].sort(
    ([left], [right]) => left.localeCompare(right),
  )) {
    const integrityResult = integrity.get(ref);
    if (!integrityResult) {
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "No integrity result exists for an activated asset.",
        { assetRef: ref },
      );
    }
    const targetPaths = [...touched.targets].sort();
    manifestEntries.push({
      sequence: 0,
      assetRef: ref,
      recipeRef: options.plan.recipeRef,
      sourceDigest: integrityResult.expected,
      currentDigest: await digestTargetPaths(options.repoRoot, targetPaths),
      targetPaths,
      planId: options.plan.planId,
      activatedAt: options.activatedAt,
      actorAlias: options.actorAlias,
      state: touched.staged ? "CONFLICT_STAGED" : "UNCHANGED",
      digestVerification: integrityResult.overridden
        ? {
            status: "OVERRIDDEN",
            observedDigest: integrityResult.observed,
            reason: options.force!.reason,
            actorAcknowledged: true,
          }
        : { status: "VERIFIED" },
      provenance: {
        origin: "PARTNER_ASSET",
        originAssetRef: ref,
        appliedPlanId: options.plan.planId,
      },
    });
  }
  await appendManifestEntries(
    options.repoRoot,
    manifestEntries,
    onPrepareManifest,
  );

  return {
    schemaVersion: "shape.apply-result.v1",
    planId: options.plan.planId,
    written: written.sort(),
    staged: staged.sort(),
    reused: reused.sort(),
    skipped: skipped.sort((left, right) =>
      left.targetPath.localeCompare(right.targetPath),
    ),
    manifestPath: MANIFEST_PATH,
  };
}

interface ActivationJournal {
  planId: string;
  state: "PREPARED" | "COMMITTED" | "ROLLED_BACK";
  /** Do not mistake an earlier commit of the same plan for this attempt. */
  manifestEntryCountBefore?: number;
  ownedFiles: Array<{ path: string; digest: string }>;
}

async function writeActivationJournal(
  repoRoot: string,
  path: string,
  journal: ActivationJournal,
): Promise<void> {
  const temporary = await resolveInsideWithoutSymlinks(
    repoRoot,
    `.shape/transactions/${journal.planId}.${randomUUID()}.tmp`,
    { allowMissing: true },
  );
  await writeFile(temporary, JSON.stringify(journal), {
    flag: "wx",
    mode: 0o600,
  });
  try {
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

async function rollbackActivation(
  repoRoot: string,
  journal: ActivationJournal,
): Promise<void> {
  for (const file of [...journal.ownedFiles].reverse()) {
    const absolute = await resolveInsideWithoutSymlinks(repoRoot, file.path, {
      allowMissing: true,
    });
    if (!existsSync(absolute)) continue;
    if ((await sha256File(absolute)) !== file.digest) {
      throw new ShapeError(
        "E_CONFLICT",
        "Recovery preserved a file changed since activation; review it before retrying.",
        { path: file.path },
      );
    }
    await unlink(absolute);
  }
}

/**
 * Serialize SHAPE activations and journal owned writes. Ordinary failures roll
 * back; interrupted processes require explicit recovery. Customer files are
 * never rollback targets. The repository must not be concurrently modified by
 * another writer outside SHAPE during activation.
 */
export async function applyActivation(
  options: ApplyActivationOptions,
  configuredLimits: Partial<ArtifactResourceLimits> = {},
): Promise<ApplyResult> {
  assertActivationPlanIntegrity(options.plan);
  const stateDir = await resolveInsideWithoutSymlinks(
    options.repoRoot,
    ".shape",
    { allowMissing: true },
  );
  await mkdir(stateDir, { recursive: true });
  const lockPath = await resolveInsideWithoutSymlinks(
    options.repoRoot,
    ".shape/activation.lock",
    { allowMissing: true },
  );
  const journalPath = await resolveInsideWithoutSymlinks(
    options.repoRoot,
    `.shape/transactions/${options.plan.planId}.json`,
    { allowMissing: true },
  );
  const lock = await open(lockPath, "wx").catch(() => {
    throw new ShapeError(
      "E_CONFLICT",
      "An activation is running or needs explicit recovery.",
    );
  });
  let journal: ActivationJournal | undefined;
  try {
    await lock.writeFile(
      JSON.stringify({ planId: options.plan.planId, pid: process.pid }),
    );
    await resolveInsideWithoutSymlinks(options.repoRoot, MANIFEST_PATH, {
      allowMissing: true,
    });
    const pendingManifest = await resolveInsideWithoutSymlinks(
      options.repoRoot,
      `${MANIFEST_PATH}.tmp`,
      { allowMissing: true },
    );
    if (existsSync(pendingManifest))
      throw new ShapeError(
        "E_CONFLICT",
        "A pending manifest write requires recovery before activation.",
      );
    if (existsSync(journalPath)) {
      const previous = JSON.parse(
        await readFile(journalPath, "utf8"),
      ) as ActivationJournal;
      if (previous.state === "PREPARED")
        throw new ShapeError(
          "E_CONFLICT",
          "An interrupted activation requires recovery before retrying.",
        );
    }
    await verifyArtifacts(options, configuredLimits);
    const assets = new Map(
      options.selectedAssets.map((entry) => [assetRef(entry.asset), entry]),
    );
    const ownedFiles: ActivationJournal["ownedFiles"] = [];
    const targets = new Set<string>();
    // Validate the entire plan before copying its first file.
    for (const action of options.plan.actions) {
      if (
        ["CUSTOMER_INPUT_REQUIRED", "UNSUPPORTED"].includes(
          action.classification,
        )
      )
        continue;
      if (targets.has(action.targetPath))
        throw new ShapeError("E_CONFLICT", "Multiple actions target one path.");
      targets.add(action.targetPath);
      const selected = assets.get(action.assetRef);
      if (!selected)
        throw new ShapeError(
          "E_SCHEMA_INVALID",
          "An activation asset is missing.",
        );
      const source = await resolveInsideWithoutSymlinks(
        selected.artifactRoot,
        action.sourcePath,
      );
      const digest = await sha256File(source);
      if (digest !== action.sourceDigest && !options.force)
        throw new ShapeError("E_DIGEST_MISMATCH", "A planned source changed.");
      const target = await resolveInsideWithoutSymlinks(
        options.repoRoot,
        action.targetPath,
        { allowMissing: true },
      );
      const direct = action.classification === "ADD_NEW" && !existsSync(target);
      const identical =
        existsSync(target) && (await sha256File(target)) === digest;
      const destination = direct
        ? action.targetPath
        : `.shape/staging/${options.plan.planId}/${action.targetPath}`;
      const absolute = await resolveInsideWithoutSymlinks(
        options.repoRoot,
        destination,
        { allowMissing: true },
      );
      if (
        !direct &&
        identical &&
        ["ADD_NEW", "REUSE_EXISTING"].includes(action.classification)
      )
        continue;
      if (existsSync(absolute)) {
        if ((await sha256File(absolute)) !== digest)
          throw new ShapeError(
            "E_CONFLICT",
            "A staging destination contains different content.",
          );
      } else ownedFiles.push({ path: destination, digest });
    }
    journal = {
      planId: options.plan.planId,
      state: "PREPARED",
      manifestEntryCountBefore: (await loadManifest(options.repoRoot)).entries
        .length,
      ownedFiles,
    };
    await mkdir(dirname(journalPath), { recursive: true });
    await writeActivationJournal(options.repoRoot, journalPath, journal);
    const result = await applyActivationUnlocked(
      options,
      async (path, digest) => {
        journal!.ownedFiles.push({ path, digest });
        await writeActivationJournal(options.repoRoot, journalPath, journal!);
      },
      configuredLimits,
    );
    journal.state = "COMMITTED";
    await writeActivationJournal(options.repoRoot, journalPath, journal);
    return result;
  } catch (error) {
    try {
      if (
        journal &&
        journal.state !== "COMMITTED" &&
        !(await loadManifest(options.repoRoot)).entries
          .slice(journal.manifestEntryCountBefore ?? 0)
          .some((entry) => entry.planId === journal!.planId)
      ) {
        await rollbackActivation(options.repoRoot, journal);
        journal.state = "ROLLED_BACK";
        await writeActivationJournal(options.repoRoot, journalPath, journal);
      }
    } catch (recoveryError) {
      // An unreadable manifest is an UNKNOWN commit state, not proof that the
      // writes were uncommitted. Preserve files and the PREPARED journal for
      // explicit recovery; retain the initiating failure as the primary cause.
      throw new AggregateError(
        [error, recoveryError],
        `${error instanceof Error ? error.message : "Activation failed."} Automatic recovery is incomplete; preserve the transaction journal, restore manifest access and run explicit recovery.`,
        { cause: error },
      );
    }
    throw error;
  } finally {
    try {
      await lock.close();
    } finally {
      await unlink(lockPath);
    }
  }
}

export async function recoverActivation(options: {
  repoRoot: string;
  planId: string;
  confirm: true;
}): Promise<void> {
  if (options.confirm !== true)
    throw new ShapeError("E_CONFLICT", "Recovery requires confirmation.");
  const journalPath = await resolveInsideWithoutSymlinks(
    options.repoRoot,
    `.shape/transactions/${options.planId}.json`,
  );
  const journal = JSON.parse(
    await readFile(journalPath, "utf8"),
  ) as ActivationJournal;
  if (
    journal.planId !== options.planId ||
    !Array.isArray(journal.ownedFiles) ||
    (journal.manifestEntryCountBefore !== undefined &&
      (!Number.isSafeInteger(journal.manifestEntryCountBefore) ||
        journal.manifestEntryCountBefore < 0))
  )
    throw new ShapeError("E_SCHEMA_INVALID", "Invalid activation journal.");
  const lockPath = await resolveInsideWithoutSymlinks(
    options.repoRoot,
    ".shape/activation.lock",
    { allowMissing: true },
  );
  if (existsSync(lockPath)) {
    const owner = JSON.parse(await readFile(lockPath, "utf8")) as {
      planId: string;
      pid: number;
    };
    if (
      owner.planId !== options.planId ||
      !Number.isInteger(owner.pid) ||
      owner.pid < 1
    )
      throw new ShapeError(
        "E_CONFLICT",
        "Recovery lock does not match the plan.",
      );
    let active = true;
    try {
      process.kill(owner.pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") active = false;
    }
    if (active)
      throw new ShapeError("E_CONFLICT", "Cannot recover an active process.");
  }
  const committed = (await loadManifest(options.repoRoot)).entries
    .slice(
      journal.state === "COMMITTED"
        ? 0
        : (journal.manifestEntryCountBefore ?? 0),
    )
    .some((entry) => entry.planId === options.planId);
  if (!committed && journal.state === "PREPARED")
    await rollbackActivation(options.repoRoot, journal);
  journal.state = committed ? "COMMITTED" : "ROLLED_BACK";
  await writeActivationJournal(options.repoRoot, journalPath, journal);
  if (existsSync(lockPath)) await unlink(lockPath);
}
