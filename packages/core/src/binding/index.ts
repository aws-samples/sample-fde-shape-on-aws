import { readFile } from "node:fs/promises";
import { sha256Bytes, sha256Canonical } from "../digest/index.js";
import { ShapeError } from "../errors.js";
import { loadManifest } from "../manifest/index.js";
import { resolveInsideWithoutSymlinks } from "../paths.js";

/** Verify selected source against a materialized runtime, without domain assumptions. */
export async function verifySelectedBindings(options: {
  repoRoot: string;
  runtimeRoot: string;
  planId: string;
  assetRefs: string[];
  adapterId: string;
  adapterVersion: string;
}) {
  if (
    !options.assetRefs.length ||
    new Set(options.assetRefs).size !== options.assetRefs.length ||
    !/^\d+\.\d+\.\d+$/.test(options.adapterVersion)
  )
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "Binding requires distinct exact asset references and a versioned adapter.",
    );
  const manifest = await loadManifest(options.repoRoot);
  const bindings = [];
  for (const assetRef of [...options.assetRefs].sort()) {
    const entries = manifest.entries.filter(
      (entry) => entry.assetRef === assetRef && entry.planId === options.planId,
    );
    if (
      entries.length !== 1 ||
      entries[0]!.state !== "UNCHANGED" ||
      entries[0]!.digestVerification.status !== "VERIFIED"
    )
      throw new ShapeError(
        "E_NOT_ACTIVATED",
        "The exact selected activation is not eligible for byte-identical binding.",
      );
    const entry = entries[0]!;
    const files = [];
    for (const path of [...new Set(entry.targetPaths)].sort()) {
      const source = await resolveInsideWithoutSymlinks(options.repoRoot, path);
      const destination = await resolveInsideWithoutSymlinks(
        options.runtimeRoot,
        path,
      );
      const [sourceBytes, runtimeBytes] = await Promise.all([
        readFile(source),
        readFile(destination),
      ]);
      if (!sourceBytes.equals(runtimeBytes))
        throw new ShapeError(
          "E_DIGEST_MISMATCH",
          "Runtime material differs from selected activated source.",
          { assetRef, path },
        );
      files.push({ path, digest: sha256Bytes(sourceBytes) });
    }
    if (!files.length || sha256Canonical(files) !== entry.currentDigest)
      throw new ShapeError(
        "E_DIGEST_MISMATCH",
        "The selected source no longer matches its activated digest.",
        { assetRef },
      );
    bindings.push({
      assetRef,
      sourceDigest: entry.sourceDigest,
      activatedDigest: entry.currentDigest,
      files,
    });
  }
  return {
    schemaVersion: "shape.runtime-binding.v1",
    planId: options.planId,
    adapterId: options.adapterId,
    adapterVersion: options.adapterVersion,
    bindings,
  };
}
