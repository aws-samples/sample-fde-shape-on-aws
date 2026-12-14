import { constants, existsSync } from "node:fs";
import { mkdir, open, readdir, realpath, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";

import { assetRef } from "../asset/index.js";
import { canonicalizeJson } from "../canonical/index.js";
import { sha256Bytes, sha256Canonical } from "../digest/index.js";
import { ShapeError } from "../errors.js";
import { UUID_NAMESPACE_URL, uuidV5 } from "../ids/index.js";
import {
  normalizeRelativePath,
  resolveInside,
  resolveInsideWithoutSymlinks,
} from "../paths.js";
import { assertBoundary } from "../privacy/index.js";
import type { PromotionCandidate, ShapeAsset } from "../types/index.js";

const EXACT_SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;

function compareSemver(left: string, right: string): number {
  const leftMatch = EXACT_SEMVER.exec(left);
  const rightMatch = EXACT_SEMVER.exec(right);
  if (!leftMatch || !rightMatch) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "Promotion versions must be exact semantic versions.",
    );
  }
  for (let index = 1; index <= 3; index += 1) {
    const difference = Number(leftMatch[index]) - Number(rightMatch[index]);
    if (difference !== 0) return difference;
  }
  return left.localeCompare(right);
}

function tokens(asset: ShapeAsset): Set<string> {
  return new Set(
    [
      asset.description,
      ...asset.applicability.useCaseFamilies,
      ...asset.applicability.businessTasks,
    ]
      .join(" ")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length >= 3),
  );
}

export function overlapScore(left: ShapeAsset, right: ShapeAsset): number {
  if (left.source.uri === right.source.uri) return 1;
  const leftTokens = tokens(left);
  const rightTokens = tokens(right);
  const union = new Set([...leftTokens, ...rightTokens]);
  if (union.size === 0) return 0;
  const intersection = [...leftTokens].filter((token) =>
    rightTokens.has(token),
  ).length;
  return Number((intersection / union.size).toFixed(4));
}

function overlapBand(score: number): "HIGH" | "LOW" | "MEDIUM" {
  if (score >= 0.7) return "HIGH";
  if (score >= 0.4) return "MEDIUM";
  return "LOW";
}

export interface PreparePromotionOptions {
  repoRoot: string;
  candidateDir: string;
  asset: ShapeAsset;
  proposedVersion: string;
  sourcePaths: string[];
  preparedAt: string;
  preparedByAlias: string;
  reproduction: "PARTNER_OWNED" | "SYNTHETIC";
  syntheticRoot?: string;
  scope: "CUSTOMER_SPECIFIC" | "REUSABLE";
  catalogAssets?: ShapeAsset[];
}

function pathsOverlap(left: string, right: string): boolean {
  const rel = relative(left, right);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== "..");
}

async function canonicalSourceRoot(root: string): Promise<string> {
  try {
    await resolveInsideWithoutSymlinks(root, ".");
    return await realpath(resolve(root));
  } catch {
    throw new ShapeError(
      "E_UNSAFE_PROMOTION",
      "Promotion source root must be a real directory without symbolic links.",
    );
  }
}

async function readPromotionSource(
  sourceRoot: string,
  path: string,
): Promise<{ bytes: Buffer; digest: string; text: string }> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const absolute = await resolveInsideWithoutSymlinks(sourceRoot, path);
    handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW);
    if (!(await handle.stat()).isFile()) {
      throw new TypeError("Promotion source is not a regular file.");
    }
    const bytes = await handle.readFile();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { bytes, digest: sha256Bytes(bytes), text };
  } catch {
    throw new ShapeError(
      "E_UNSAFE_PROMOTION",
      "Promotion source must be a readable, non-symlinked text file.",
      { path },
    );
  } finally {
    await handle?.close();
  }
}

export async function preparePromotion(
  options: PreparePromotionOptions,
): Promise<PromotionCandidate> {
  if (options.scope === "CUSTOMER_SPECIFIC") {
    throw new ShapeError(
      "E_CUSTOMER_SPECIFIC",
      "Customer-specific material cannot be prepared for partner publication.",
    );
  }
  if (compareSemver(options.proposedVersion, options.asset.version) <= 0) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "The proposed version must be newer than the source asset version.",
    );
  }
  if (options.sourcePaths.length === 0) {
    throw new ShapeError(
      "E_UNSAFE_PROMOTION",
      "Promotion preparation requires an explicit source-path allowlist.",
    );
  }

  const repoRoot = await canonicalSourceRoot(options.repoRoot);
  let sourceRoot = repoRoot;
  if (options.reproduction === "SYNTHETIC") {
    if (!options.syntheticRoot) {
      throw new ShapeError(
        "E_UNSAFE_PROMOTION",
        "Synthetic promotion requires an explicit reproduction root.",
      );
    }
    sourceRoot = await canonicalSourceRoot(options.syntheticRoot);
    if (
      pathsOverlap(repoRoot, sourceRoot) ||
      pathsOverlap(sourceRoot, repoRoot)
    ) {
      throw new ShapeError(
        "E_UNSAFE_PROMOTION",
        "Synthetic reproduction root must be separate from the customer repository.",
      );
    }
  }

  const overlaps = (options.catalogAssets ?? [])
    .filter((candidate) => candidate.kind === options.asset.kind)
    .map((candidate) => {
      const score = overlapScore(options.asset, candidate);
      return {
        assetRef: assetRef(candidate),
        score,
        band: overlapBand(score),
      };
    })
    .filter((entry) => entry.score > 0)
    .sort(
      (left, right) =>
        right.score - left.score || left.assetRef.localeCompare(right.assetRef),
    );
  if (
    options.asset.tier === "VERIFIED" &&
    overlaps.some(
      (overlap) =>
        overlap.band === "HIGH" &&
        !options.asset.lineage.replaces.includes(overlap.assetRef),
    )
  ) {
    throw new ShapeError(
      "E_CONFLICT",
      "High overlap blocks a verified candidate until lineage records consolidation or replacement.",
    );
  }

  const sources = [];
  for (const sourcePath of [...new Set(options.sourcePaths)].sort()) {
    const normalized = normalizeRelativePath(sourcePath);
    if (normalized.split("/")[0]?.toLowerCase() === ".shape") {
      throw new ShapeError(
        "E_UNSAFE_PROMOTION",
        "Promotion sources cannot originate from .shape.",
        { path: normalized },
      );
    }
    const source = await readPromotionSource(sourceRoot, normalized);
    assertBoundary(source.text);
    sources.push({ ...source, path: normalized });
  }

  const candidateAbsolute = await resolveInsideWithoutSymlinks(
    options.repoRoot,
    options.candidateDir,
    { allowMissing: true },
  ).catch(() => {
    throw new ShapeError(
      "E_UNSAFE_PROMOTION",
      "Promotion candidate path cannot traverse symbolic links.",
      { path: options.candidateDir },
    );
  });
  if (existsSync(candidateAbsolute)) {
    const entries = await readdir(candidateAbsolute);
    if (entries.length > 0) {
      throw new ShapeError(
        "E_ALREADY_EXISTS",
        "The promotion candidate directory must be empty.",
        { path: options.candidateDir },
      );
    }
  }
  await mkdir(candidateAbsolute, { recursive: true });
  await resolveInsideWithoutSymlinks(
    options.repoRoot,
    options.candidateDir,
  ).catch(() => {
    throw new ShapeError(
      "E_UNSAFE_PROMOTION",
      "Promotion candidate path cannot traverse symbolic links.",
      { path: options.candidateDir },
    );
  });

  const files: PromotionCandidate["files"] = [];
  for (const source of sources) {
    const targetAbsolute = resolveInside(candidateAbsolute, source.path);
    await mkdir(dirname(targetAbsolute), { recursive: true });
    await writeFile(targetAbsolute, source.bytes, { flag: "wx" });
    files.push({ path: source.path, digest: source.digest });
  }

  const proposedAssetRef = assetRef({
    ...options.asset,
    version: options.proposedVersion,
  });
  const body = {
    schemaVersion: "shape.promotion-candidate.v1" as const,
    assetRef: proposedAssetRef,
    proposedVersion: options.proposedVersion,
    preparedAt: options.preparedAt,
    preparedByAlias: options.preparedByAlias,
    reproduction: options.reproduction,
    status: "PREPARED_FOR_REVIEW" as const,
    files,
    overlaps,
  };
  const candidate: PromotionCandidate = {
    candidateId: uuidV5(canonicalizeJson(body), UUID_NAMESPACE_URL),
    ...body,
  };
  assertBoundary(candidate);
  await writeFile(
    resolveInside(candidateAbsolute, "candidate.json"),
    `${canonicalizeJson(candidate)}\n`,
    { encoding: "utf8", flag: "wx" },
  );
  return candidate;
}
