import { Buffer } from "node:buffer";

import {
  assertSha256Digest,
  sha256Bytes,
  type Sha256Digest,
} from "../digest/index.js";
import { ShapeError } from "../errors.js";
import { assertBoundary } from "../privacy/index.js";
import type { ShapeAsset } from "../types/index.js";
import {
  artifactResourceLimits,
  assertArtifactLimit,
  type ArtifactResourceLimits,
} from "../limits.js";

export interface ExactS3ArtifactReference {
  bucket: string;
  key: string;
  versionId: string;
  digest: Sha256Digest;
}

export type VersionedArtifactBody =
  AsyncIterable<Uint8Array> | Uint8Array | string;

export interface VersionedArtifactReadResult {
  body: VersionedArtifactBody;
  versionId: string;
}

export interface VersionedArtifactReader {
  getObject(input: {
    bucket: string;
    key: string;
    versionId: string;
    abortSignal?: AbortSignal;
  }): Promise<VersionedArtifactReadResult>;
}

export interface ResolvedS3Artifact extends ExactS3ArtifactReference {
  bytes: Uint8Array;
}

function invalidArtifact(message: string): never {
  throw new ShapeError("E_SCHEMA_INVALID", message);
}

export function resolveExactS3Artifact(
  source: Pick<ShapeAsset["source"], "digest" | "immutableRef" | "uri">,
): ExactS3ArtifactReference {
  assertSha256Digest(source.digest);

  let parsed: URL;
  try {
    parsed = new URL(source.uri);
  } catch {
    return invalidArtifact("Artifact source must be a valid S3 URI.");
  }
  if (parsed.protocol !== "s3:") {
    return invalidArtifact("Artifact source must use the s3:// scheme.");
  }
  if (
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    parsed.searchParams.size !== 1
  ) {
    return invalidArtifact(
      "Artifact source must contain only an exact S3 versionId query.",
    );
  }

  const bucket = parsed.hostname;
  const key = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
  const uriVersionId = parsed.searchParams.get("versionId") ?? "";
  const immutableVersionId = source.immutableRef.startsWith("versionId:")
    ? source.immutableRef.slice("versionId:".length)
    : "";
  if (!bucket || !key || !uriVersionId || !immutableVersionId) {
    return invalidArtifact(
      "Artifact source must identify a bucket, key, and immutable S3 versionId.",
    );
  }
  if (uriVersionId !== immutableVersionId) {
    throw new ShapeError(
      "E_CONFLICT",
      "Artifact URI and immutable reference identify different S3 versions.",
    );
  }

  const reference = {
    bucket,
    key,
    versionId: uriVersionId,
    digest: source.digest,
  };
  assertBoundary({ bucket, key, versionId: uriVersionId });
  return reference;
}

async function bodyBytes(
  body: VersionedArtifactBody,
  limits: ArtifactResourceLimits,
  signal: AbortSignal,
  deadline: number,
): Promise<Uint8Array> {
  if (typeof body === "string") {
    assertArtifactLimit(
      Buffer.byteLength(body),
      limits.maxArtifactBytes,
      "Artifact bytes",
    );
    return Buffer.from(body, "utf8");
  }
  if (body instanceof Uint8Array) {
    assertArtifactLimit(
      body.byteLength,
      limits.maxArtifactBytes,
      "Artifact bytes",
    );
    return body;
  }
  if (!(Symbol.asyncIterator in body))
    throw new ShapeError(
      "E_RESOURCE_LIMIT",
      "Artifact readers must expose bounded bytes or an async iterable, not an unbounded body transform.",
    );

  // Grow a byte buffer, not an unbounded array of per-chunk objects.
  let bytes = Buffer.alloc(0);
  let length = 0;
  for await (const chunk of body) {
    signal.throwIfAborted();
    if (Date.now() >= deadline)
      throw new ShapeError(
        "E_RESOURCE_LIMIT",
        "Artifact retrieval exceeded its time limit.",
      );
    if (!(chunk instanceof Uint8Array))
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "Artifact stream chunks must be bytes.",
      );
    const nextLength = length + chunk.byteLength;
    assertArtifactLimit(nextLength, limits.maxArtifactBytes, "Artifact bytes");
    if (bytes.length < nextLength) {
      const grown = Buffer.alloc(
        Math.min(
          limits.maxArtifactBytes,
          Math.max(nextLength, 64 * 1024, bytes.length * 2),
        ),
      );
      bytes.copy(grown, 0, 0, length);
      bytes = grown;
    }
    bytes.set(chunk, length);
    length = nextLength;
  }
  return bytes.subarray(0, length);
}

export async function fetchExactS3Artifact(
  reference: ExactS3ArtifactReference,
  reader: VersionedArtifactReader,
  configuredLimits: Partial<ArtifactResourceLimits> = {},
): Promise<ResolvedS3Artifact> {
  const limits = artifactResourceLimits(configuredLimits);
  assertSha256Digest(reference.digest);
  assertBoundary({
    bucket: reference.bucket,
    key: reference.key,
    versionId: reference.versionId,
  });

  const controller = new AbortController();
  const deadline = Date.now() + limits.readTimeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(
        new ShapeError(
          "E_RESOURCE_LIMIT",
          "Artifact retrieval exceeded its time limit.",
        ),
      );
    }, limits.readTimeoutMs);
  });
  let bytes: Uint8Array;
  try {
    bytes = await Promise.race([
      (async () => {
        const result = await reader.getObject({
          bucket: reference.bucket,
          key: reference.key,
          versionId: reference.versionId,
          abortSignal: controller.signal,
        });
        controller.signal.throwIfAborted();
        if (result.versionId !== reference.versionId)
          throw new ShapeError(
            "E_CONFLICT",
            "Artifact reader returned a different S3 object version.",
          );
        return bodyBytes(result.body, limits, controller.signal, deadline);
      })(),
      timedOut,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
  }
  const observed = sha256Bytes(bytes);
  if (observed !== reference.digest) {
    throw new ShapeError(
      "E_DIGEST_MISMATCH",
      "The exact S3 artifact version does not match its declared SHA-256 digest.",
      { expected: reference.digest, observed },
    );
  }
  return { ...reference, bytes };
}
