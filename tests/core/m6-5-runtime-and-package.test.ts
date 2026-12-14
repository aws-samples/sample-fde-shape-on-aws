import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  createSignedArtifactPackage,
  importSignedArtifactPackage,
  resolveRuntimeTarget,
  sha256Bytes,
  type ArtifactBundle,
} from "../../packages/core/dist/index.js";

const bundle: ArtifactBundle = {
  schemaVersion: "shape.artifact-bundle.v1",
  files: [
    {
      path: "skill/SKILL.md",
      contentBase64: Buffer.from("customer-editable source\n").toString(
        "base64",
      ),
      sha256: sha256Bytes("customer-editable source\n"),
    },
  ],
};

function signedPackage() {
  const keys = generateKeyPairSync("ed25519");
  const artifactPackage = createSignedArtifactPackage({
    assetRef: "skill.invoice-resolution@1.0.0",
    bundle,
    issuedAt: "2026-09-24T12:00:00Z",
    notBefore: "2026-09-24T12:00:00Z",
    expiresAt: "2026-09-25T12:00:00Z",
    signingKeyId: "partner-release-key-2026-09",
    privateKey: keys.privateKey,
  });
  return { artifactPackage, publicKey: keys.publicKey };
}

describe("M6.5 runtime targets", () => {
  it("keeps SHAPE responsibilities identical across native harness targets", () => {
    const managed = resolveRuntimeTarget("AGENTCORE_MANAGED_HARNESS");
    const strands = resolveRuntimeTarget("STRANDS_HARNESS");

    expect(managed.assemblyMode).toBe("CONFIGURATION_FIRST");
    expect(strands.assemblyMode).toBe("CODE_FIRST");
    expect(strands.shapeResponsibility).toEqual(managed.shapeResponsibility);
    expect(managed.nativeSurface).toBe("AGENTCORE_TOOLKIT");
    expect(strands.nativeSurface).toBe("STRANDS_AGENTS_SDK");
  });
});

describe("M6.5 signed package import", () => {
  it("verifies identity, digest, validity, and signature before extraction", async () => {
    const { artifactPackage, publicKey } = signedPackage();
    const destination = await mkdtemp(join(tmpdir(), "shape-package-"));
    const result = await importSignedArtifactPackage(
      artifactPackage,
      destination,
      {
        expectedAssetRef: "skill.invoice-resolution@1.0.0",
        expectedSigningKeyId: "partner-release-key-2026-09",
        publicKey,
        now: "2026-09-24T18:00:00Z",
      },
    );

    expect(result.files).toEqual(["skill/SKILL.md"]);
    expect(await readFile(join(destination, "skill/SKILL.md"), "utf8")).toBe(
      "customer-editable source\n",
    );
  });

  it("rejects tampering, expiry, and the wrong trusted key identity", async () => {
    const { artifactPackage, publicKey } = signedPackage();
    const destination = await mkdtemp(join(tmpdir(), "shape-package-"));
    const tampered = {
      ...artifactPackage,
      bundle: {
        ...artifactPackage.bundle,
        files: artifactPackage.bundle.files.map((file) => ({
          ...file,
          contentBase64: Buffer.from("tampered\n").toString("base64"),
        })),
      },
    };

    await expect(
      importSignedArtifactPackage(tampered, destination, {
        expectedAssetRef: "skill.invoice-resolution@1.0.0",
        expectedSigningKeyId: "partner-release-key-2026-09",
        publicKey,
        now: "2026-09-24T18:00:00Z",
      }),
    ).rejects.toMatchObject({ code: "E_DIGEST_MISMATCH" });

    await expect(
      importSignedArtifactPackage(artifactPackage, destination, {
        expectedAssetRef: "skill.invoice-resolution@1.0.0",
        expectedSigningKeyId: "partner-release-key-2026-09",
        publicKey,
        now: "2026-09-26T18:00:00Z",
      }),
    ).rejects.toMatchObject({ code: "E_PACKAGE_EXPIRED" });

    await expect(
      importSignedArtifactPackage(artifactPackage, destination, {
        expectedAssetRef: "skill.invoice-resolution@1.0.0",
        expectedSigningKeyId: "different-key",
        publicKey,
        now: "2026-09-24T18:00:00Z",
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });
  });
});
