import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, relative } from "node:path";

import { canonicalizeJson } from "../canonical/index.js";
import { sha256Bytes, sha256Canonical, sha256File } from "../digest/index.js";
import { ShapeError } from "../errors.js";
import { resolveInsideWithoutSymlinks } from "../paths.js";
import type {
  ActivationManifest,
  ActivationManifestEntry,
} from "../types/index.js";

export const MANIFEST_PATH = ".shape/activation-manifest.json";

export async function loadManifest(
  repoRoot: string,
): Promise<ActivationManifest> {
  const absolute = await resolveInsideWithoutSymlinks(repoRoot, MANIFEST_PATH, {
    allowMissing: true,
  });
  if (!existsSync(absolute)) {
    return {
      schemaVersion: "shape.activation-manifest.v1",
      manifestRevision: 0,
      entries: [],
    };
  }
  const parsed = JSON.parse(
    await readFile(absolute, "utf8"),
  ) as ActivationManifest;
  if (
    parsed.schemaVersion !== "shape.activation-manifest.v1" ||
    !Array.isArray(parsed.entries) ||
    !Number.isInteger(parsed.manifestRevision)
  ) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "The customer-local activation manifest is invalid.",
    );
  }
  return parsed;
}

export async function digestTargetPaths(
  repoRoot: string,
  targetPaths: string[],
): Promise<string> {
  const entries = [];
  for (const path of [...new Set(targetPaths)].sort()) {
    const absolute = await resolveInsideWithoutSymlinks(repoRoot, path, {
      allowMissing: true,
    });
    entries.push({
      path,
      digest: existsSync(absolute) ? await sha256File(absolute) : "MISSING",
    });
  }
  return sha256Canonical(entries);
}

export async function appendManifestEntries(
  repoRoot: string,
  entries: ActivationManifestEntry[],
  onPrepareWrite?: (path: string, digest: string) => Promise<void>,
): Promise<ActivationManifest> {
  const current = await loadManifest(repoRoot);
  const existingKeys = new Set(
    current.entries.map((entry) => `${entry.planId}\0${entry.assetRef}`),
  );
  const additions = entries.filter(
    (entry) => !existingKeys.has(`${entry.planId}\0${entry.assetRef}`),
  );
  if (additions.length === 0) return current;

  const next: ActivationManifest = {
    schemaVersion: "shape.activation-manifest.v1",
    manifestRevision: current.manifestRevision + 1,
    entries: [
      ...current.entries,
      ...additions.map((entry, index) => ({
        ...entry,
        sequence: current.entries.length + index + 1,
      })),
    ],
  };
  const absolute = await resolveInsideWithoutSymlinks(repoRoot, MANIFEST_PATH, {
    allowMissing: true,
  });
  await mkdir(dirname(absolute), { recursive: true });
  const temporary = `${absolute}.tmp`;
  await resolveInsideWithoutSymlinks(repoRoot, `${MANIFEST_PATH}.tmp`, {
    allowMissing: true,
  });
  const bytes = `${canonicalizeJson(next)}\n`;
  if (onPrepareWrite)
    await onPrepareWrite(`${MANIFEST_PATH}.tmp`, sha256Bytes(bytes));
  await writeFile(temporary, bytes, {
    encoding: "utf8",
    flag: "wx",
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
    throw new ShapeError(
      "E_CONFLICT",
      "A previous manifest write is still pending.",
      { path: relative(repoRoot, temporary) },
    );
  });
  await rename(temporary, absolute);
  return next;
}

export async function detectManifestModifications(
  repoRoot: string,
  manifest?: ActivationManifest,
): Promise<ActivationManifestEntry[]> {
  const resolvedManifest = manifest ?? (await loadManifest(repoRoot));
  const result: ActivationManifestEntry[] = [];
  for (const entry of resolvedManifest.entries) {
    const currentDigest = await digestTargetPaths(repoRoot, entry.targetPaths);
    result.push({
      ...entry,
      currentDigest,
      state:
        entry.state === "CONFLICT_STAGED"
          ? "CONFLICT_STAGED"
          : currentDigest === entry.currentDigest
            ? entry.state
            : "CUSTOMER_MODIFIED",
    });
  }
  return result;
}
