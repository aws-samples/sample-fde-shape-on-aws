import { lstat } from "node:fs/promises";
import { lstatSync } from "node:fs";
import { relative, resolve, sep } from "node:path";

import { ShapeError } from "./errors.js";

export function resolveInside(root: string, candidate: string): string {
  const absoluteRoot = resolve(root);
  const absoluteCandidate = resolve(absoluteRoot, candidate);
  const rel = relative(absoluteRoot, absoluteCandidate);
  if (rel === "" || (!rel.startsWith(`..${sep}`) && rel !== "..")) {
    return absoluteCandidate;
  }
  throw new ShapeError("E_INVALID_PATH", "Path escapes the authorized root.", {
    path: candidate,
  });
}

export function normalizeRelativePath(path: string): string {
  const normalized = path.replaceAll("\\", "/").replace(/^\.\/+/, "");
  if (
    normalized.length === 0 ||
    normalized.startsWith("/") ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.includes("/../")
  ) {
    throw new ShapeError("E_INVALID_PATH", "Expected a safe relative path.", {
      path,
    });
  }
  return normalized;
}

/** Synchronous counterpart for the synchronous inspection API. */
export function resolveInsideWithoutSymlinksSync(
  root: string,
  candidate: string,
): string {
  const absoluteRoot = resolve(root);
  const absoluteCandidate = resolveInside(absoluteRoot, candidate);
  const reject = (): never => {
    throw new ShapeError(
      "E_INVALID_PATH",
      "Path must remain inside the authorized root without symbolic links.",
      { path: candidate },
    );
  };
  const rootStat = lstatSync(absoluteRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) reject();
  const rel = relative(absoluteRoot, absoluteCandidate);
  let current = absoluteRoot;
  if (rel) {
    const parts = rel.split(sep);
    for (const [index, part] of parts.entries()) {
      current = resolve(current, part);
      const entry = lstatSync(current);
      if (
        entry.isSymbolicLink() ||
        (index < parts.length - 1 && !entry.isDirectory())
      )
        reject();
    }
  }
  return absoluteCandidate;
}

export async function resolveInsideWithoutSymlinks(
  root: string,
  candidate: string,
  options: { allowMissing?: boolean } = {},
): Promise<string> {
  const absoluteRoot = resolve(root);
  const absoluteCandidate = resolveInside(absoluteRoot, candidate);
  const relativeCandidate = relative(absoluteRoot, absoluteCandidate);

  const reject = (): never => {
    throw new ShapeError(
      "E_INVALID_PATH",
      "Path must remain inside the authorized root without symbolic links.",
      { path: candidate },
    );
  };

  const rootStat = await lstat(absoluteRoot).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    },
  );
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    reject();
  }

  if (relativeCandidate === "") return absoluteCandidate;

  const parts = relativeCandidate.split(sep);
  let current = absoluteRoot;
  for (const [index, part] of parts.entries()) {
    current = resolve(current, part);
    const entry = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" && options.allowMissing) return undefined;
      throw error;
    });
    if (!entry) return absoluteCandidate;
    if (
      entry.isSymbolicLink() ||
      (index < parts.length - 1 && !entry.isDirectory())
    ) {
      reject();
    }
  }
  return absoluteCandidate;
}
