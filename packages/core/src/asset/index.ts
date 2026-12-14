import { Buffer } from "node:buffer";

import { canonicalizeJson } from "../canonical/index.js";
import { assertSha256Digest } from "../digest/index.js";
import { ShapeError } from "../errors.js";
import type { ShapeAsset } from "../types/index.js";

const EXACT_SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const MUTABLE_SOURCE =
  /(?:@(?:latest|main|master)(?:$|[/?#])|:latest(?:$|[/?#])|\/(?:heads|branches)\/)/i;
const IMMUTABLE_REFERENCE =
  /^(?:[0-9a-f]{40}|sha256:[0-9a-f]{64}|(?:release-|tag-)?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?|versionId:[^\s]+)$/;

export function assetRef(
  asset: Pick<ShapeAsset, "kind" | "name" | "version">,
): string {
  const kind = asset.kind.toLowerCase().replaceAll("_", "-");
  return `${kind}.${asset.name}@${asset.version}`;
}

export function assertImmutableSource(
  source: Pick<ShapeAsset["source"], "immutableRef" | "uri">,
): void {
  if (
    MUTABLE_SOURCE.test(source.uri) ||
    !IMMUTABLE_REFERENCE.test(source.immutableRef)
  ) {
    throw new ShapeError(
      "E_MUTABLE_SOURCE",
      "Asset source must use an immutable reference and must not identify a mutable branch or tag.",
    );
  }
}

export function validateAssetSemantics(asset: ShapeAsset): void {
  if (!EXACT_SEMVER.test(asset.version)) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "Asset version must be an exact semantic version.",
    );
  }
  if (asset.description.length < 100 || asset.description.length > 300) {
    throw new ShapeError(
      "E_DESCRIPTION_LENGTH",
      "Asset description must contain between 100 and 300 characters.",
    );
  }
  if (asset.proof.knownLimitations.length === 0) {
    throw new ShapeError(
      "E_NO_LIMITATIONS",
      "Every asset must state at least one known limitation.",
    );
  }
  if (asset.proof.enforcement === "GATED" && !asset.proof.baselineEvaluation) {
    throw new ShapeError(
      "E_GATED_WITHOUT_BASELINE",
      "A gated asset must reference its baseline evaluation.",
    );
  }
  if (asset.changelog[0]?.version !== asset.version) {
    throw new ShapeError(
      "E_CHANGELOG_HEAD_MISMATCH",
      "The newest changelog entry must match the asset version.",
    );
  }
  assertSha256Digest(asset.source.digest);
  assertImmutableSource(asset.source);
  if (Buffer.byteLength(canonicalizeJson(asset), "utf8") >= 102_400) {
    throw new ShapeError(
      "E_ENVELOPE_TOO_LARGE",
      "The serialized asset envelope exceeds the Registry CUSTOM record limit.",
    );
  }
}
