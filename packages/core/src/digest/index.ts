import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { relative, resolve } from "node:path";

import { canonicalizeJson } from "../canonical/index.js";

export type Sha256Digest = `sha256:${string}`;
export type Sha256Input = string | NodeJS.ArrayBufferView;

const SHA256_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

function formatSha256(hash: ReturnType<typeof createHash>): Sha256Digest {
  return `sha256:${hash.digest("hex")}`;
}

export function isSha256Digest(value: string): value is Sha256Digest {
  return SHA256_DIGEST_PATTERN.test(value);
}

export function assertSha256Digest(
  value: string,
): asserts value is Sha256Digest {
  if (!isSha256Digest(value)) {
    throw new TypeError(
      "Digest must use the exact sha256:<64 lowercase hex> format",
    );
  }
}

export function sha256Bytes(value: Sha256Input): Sha256Digest {
  return formatSha256(createHash("sha256").update(value));
}

export function sha256Canonical(value: unknown): Sha256Digest {
  return sha256Bytes(canonicalizeJson(value));
}

export async function sha256File(path: string): Promise<Sha256Digest> {
  const hash = createHash("sha256");
  const stream = createReadStream(path);

  for await (const chunk of stream) {
    hash.update(chunk);
  }

  return formatSha256(hash);
}

async function directoryFiles(
  root: string,
  current: string,
): Promise<string[]> {
  const entries = await readdir(current, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries.sort((left, right) =>
    left.name.localeCompare(right.name),
  )) {
    const absolute = resolve(current, entry.name);
    if (entry.isSymbolicLink()) {
      throw new TypeError("Artifact directories cannot contain symbolic links");
    }
    if (entry.isDirectory()) {
      files.push(...(await directoryFiles(root, absolute)));
    } else if (entry.isFile()) {
      const stat = await lstat(absolute);
      if (!stat.isFile()) {
        throw new TypeError("Artifact directory contains an unsupported entry");
      }
      files.push(relative(root, absolute).replaceAll("\\", "/"));
    }
  }
  return files;
}

/**
 * Produces a portable digest over relative file paths and their byte digests.
 */
export async function sha256Directory(root: string): Promise<Sha256Digest> {
  const absoluteRoot = resolve(root);
  const files = await directoryFiles(absoluteRoot, absoluteRoot);
  const entries = [];
  for (const path of files) {
    entries.push({
      path,
      digest: await sha256File(resolve(absoluteRoot, path)),
    });
  }
  return sha256Canonical(entries);
}

export function verifySha256Bytes(
  value: Sha256Input,
  expected: string,
): boolean {
  assertSha256Digest(expected);
  return sha256Bytes(value) === expected;
}

export function verifySha256Canonical(
  value: unknown,
  expected: string,
): boolean {
  assertSha256Digest(expected);
  return sha256Canonical(value) === expected;
}

export async function verifySha256File(
  path: string,
  expected: string,
): Promise<boolean> {
  assertSha256Digest(expected);
  return (await sha256File(path)) === expected;
}
