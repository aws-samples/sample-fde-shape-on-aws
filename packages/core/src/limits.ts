import { ShapeError } from "./errors.js";

/** Trusted operator/API configuration, never model-selected workflow authority. */
export interface ArtifactResourceLimits {
  maxArtifactBytes: number;
  maxBundleBytes: number;
  maxFiles: number;
  maxEntries: number;
  readTimeoutMs: number;
}

export const DEFAULT_ARTIFACT_LIMITS: Readonly<ArtifactResourceLimits> =
  Object.freeze({
    maxArtifactBytes: 64 * 1024 * 1024,
    maxBundleBytes: 48 * 1024 * 1024,
    maxFiles: 1024,
    maxEntries: 8192,
    readTimeoutMs: 60_000,
  });

export function artifactResourceLimits(
  configured: Partial<ArtifactResourceLimits> = {},
): ArtifactResourceLimits {
  if (
    configured === null ||
    typeof configured !== "object" ||
    Array.isArray(configured) ||
    Object.keys(configured).some(
      (key) => !Object.hasOwn(DEFAULT_ARTIFACT_LIMITS, key),
    )
  )
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "Unknown artifact resource limits.",
    );
  const limits = { ...DEFAULT_ARTIFACT_LIMITS, ...configured };
  for (const value of Object.values(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0)
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "Artifact limits must be positive safe integers.",
      );
  }
  return limits;
}

export function assertArtifactLimit(
  observed: number,
  maximum: number,
  label: string,
): void {
  if (observed > maximum)
    throw new ShapeError(
      "E_RESOURCE_LIMIT",
      `${label} exceeds the configured artifact resource limit.`,
      { observed, maximum },
    );
}
