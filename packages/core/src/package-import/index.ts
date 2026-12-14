import {
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";

import { canonicalizeJson } from "../canonical/index.js";
import { sha256Bytes, type Sha256Digest } from "../digest/index.js";
import { ShapeError } from "../errors.js";
import {
  extractArtifactBundle,
  type ArtifactBundle,
  type ExtractArtifactBundleResult,
} from "../portfolio/index.js";

export interface ArtifactPackageManifest {
  readonly schemaVersion: "shape.artifact-package.v1";
  readonly assetRef: string;
  readonly bundleDigest: Sha256Digest;
  readonly issuedAt: string;
  readonly notBefore: string;
  readonly expiresAt: string;
  readonly signingKeyId: string;
}

export interface SignedArtifactPackage {
  readonly manifest: ArtifactPackageManifest;
  readonly bundle: ArtifactBundle;
  readonly signature: string;
}

export interface CreateArtifactPackageInput {
  readonly assetRef: string;
  readonly bundle: ArtifactBundle;
  readonly issuedAt: string;
  readonly notBefore: string;
  readonly expiresAt: string;
  readonly signingKeyId: string;
  readonly privateKey: KeyObject | string;
}

function signingBytes(
  manifest: ArtifactPackageManifest,
  bundle: ArtifactBundle,
): Buffer {
  return Buffer.from(
    canonicalizeJson({
      manifest,
      bundle,
    }),
    "utf8",
  );
}

function bundleDigest(bundle: ArtifactBundle): Sha256Digest {
  return sha256Bytes(Buffer.from(`${canonicalizeJson(bundle)}\n`, "utf8"));
}

function instant(value: string, label: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      `${label} must be an ISO instant.`,
    );
  }
  return parsed;
}

export function createSignedArtifactPackage(
  input: CreateArtifactPackageInput,
): SignedArtifactPackage {
  const issuedAt = instant(input.issuedAt, "issuedAt");
  const notBefore = instant(input.notBefore, "notBefore");
  const expiresAt = instant(input.expiresAt, "expiresAt");
  if (notBefore < issuedAt || expiresAt <= notBefore) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "Package validity must satisfy issuedAt <= notBefore < expiresAt.",
    );
  }
  const manifest: ArtifactPackageManifest = {
    schemaVersion: "shape.artifact-package.v1",
    assetRef: input.assetRef,
    bundleDigest: bundleDigest(input.bundle),
    issuedAt: input.issuedAt,
    notBefore: input.notBefore,
    expiresAt: input.expiresAt,
    signingKeyId: input.signingKeyId,
  };
  const privateKey =
    typeof input.privateKey === "string"
      ? createPrivateKey(input.privateKey)
      : input.privateKey;
  return {
    manifest,
    bundle: input.bundle,
    signature: sign(
      null,
      signingBytes(manifest, input.bundle),
      privateKey,
    ).toString("base64"),
  };
}

export async function importSignedArtifactPackage(
  artifactPackage: SignedArtifactPackage,
  destination: string,
  options: {
    readonly expectedAssetRef: string;
    readonly expectedSigningKeyId: string;
    readonly publicKey: KeyObject | string;
    readonly now: string;
  },
): Promise<ExtractArtifactBundleResult> {
  if (artifactPackage.manifest.schemaVersion !== "shape.artifact-package.v1") {
    throw new ShapeError("E_SCHEMA_INVALID", "Unsupported artifact package.");
  }
  if (
    artifactPackage.manifest.assetRef !== options.expectedAssetRef ||
    artifactPackage.manifest.signingKeyId !== options.expectedSigningKeyId
  ) {
    throw new ShapeError(
      "E_SIGNATURE_INVALID",
      "Artifact package identity does not match the trusted request.",
    );
  }
  if (
    bundleDigest(artifactPackage.bundle) !==
    artifactPackage.manifest.bundleDigest
  ) {
    throw new ShapeError(
      "E_DIGEST_MISMATCH",
      "Artifact package bundle does not match its manifest.",
    );
  }

  const now = instant(options.now, "now");
  if (now < instant(artifactPackage.manifest.notBefore, "notBefore")) {
    throw new ShapeError(
      "E_PACKAGE_NOT_YET_VALID",
      "Artifact package is not yet valid.",
    );
  }
  if (now >= instant(artifactPackage.manifest.expiresAt, "expiresAt")) {
    throw new ShapeError("E_PACKAGE_EXPIRED", "Artifact package has expired.");
  }

  const publicKey =
    typeof options.publicKey === "string"
      ? createPublicKey(options.publicKey)
      : options.publicKey;
  const signature = Buffer.from(artifactPackage.signature, "base64");
  if (
    signature.toString("base64") !== artifactPackage.signature ||
    !verify(
      null,
      signingBytes(artifactPackage.manifest, artifactPackage.bundle),
      publicKey,
      signature,
    )
  ) {
    throw new ShapeError(
      "E_SIGNATURE_INVALID",
      "Artifact package signature is not valid.",
    );
  }

  return extractArtifactBundle(artifactPackage.bundle, destination);
}
