import { describe, expect, it } from "vitest";

import {
  fetchExactS3Artifact,
  parseRegistryDescription,
  resolveExactS3Artifact,
  serializeRegistryRecord,
  sha256Bytes,
  type ShapeAsset,
} from "../../packages/core/dist/index.js";

function asset(recordType: ShapeAsset["recordType"] = "CUSTOM"): ShapeAsset {
  const body = "immutable artifact bytes";
  return {
    schemaVersion: "shape.asset.v1",
    kind: recordType === "SKILL" ? "SKILL" : "DOMAIN_PACK",
    recordType,
    name: recordType === "SKILL" ? "invoice-review" : "invoice-domain",
    displayName: recordType === "SKILL" ? "Invoice Review" : "Invoice Domain",
    version: "1.2.0",
    owner: { primary: "grounding-team", secondary: "delivery-team" },
    tier: "COMMUNITY",
    description:
      "Provides reusable partner-owned delivery material with explicit applicability, validation evidence, limitations, and exact immutable artifact provenance.",
    changelog: [
      {
        version: "1.2.0",
        date: "2026-09-21",
        change: "Added exact artifact provenance.",
        authorAlias: "grounding-team",
      },
    ],
    source: {
      uri: "s3://shape-artifacts/assets/domain/invoice/1.2.0/package.tgz?versionId=v-001",
      immutableRef: "versionId:v-001",
      digest: sha256Bytes(body),
      license: "MIT-0",
      provenance: "ORIGINAL",
    },
    applicability: {
      useCaseFamilies: ["procure-to-pay"],
      businessTasks: ["invoice-review"],
      compatibleTargets: ["agentcore-harness"],
      prerequisites: [],
      incompatibleWhen: [],
    },
    dependencies: [],
    activationRecipeRefs: [],
    proof: {
      enforcement: "DOCUMENTED",
      knownLimitations: ["Requires target-specific integration configuration."],
    },
    dataBoundary: {
      customerDataIncluded: false,
      customerIdentifiersIncluded: false,
      sanitizedForReuse: true,
    },
    lineage: { derivedFrom: [], replaces: [], supersededBy: [] },
    publicationState: "DRAFT",
  };
}

describe("M3 Registry serialization and artifacts", () => {
  it.each([
    "assets/100%/bundle#one?.json",
    "assets/literal%2Fname.json",
    "assets/space + unicode-é.json",
  ])("preserves the exact S3 key through delivery metadata: %s", (key) => {
    const input = asset();
    input.source.uri = `s3://shape-artifacts/${key
      .split("/")
      .map(encodeURIComponent)
      .join("/")}?versionId=v-001`;
    const record = serializeRegistryRecord(input);
    expect(parseRegistryDescription(record.description)?.artifact).toEqual({
      ...record.artifact,
      key,
    });
  });

  it("serializes CUSTOM records canonically with exact artifact facts", () => {
    const input = asset();
    const record = serializeRegistryRecord(input);

    expect(record.name).toBe("shape.domain-pack.invoice-domain");
    expect(record.recordVersion).toBe("1.2.0");
    expect(JSON.parse(record.descriptors.custom!.data!)).toEqual(input);
    expect(record.artifact).toEqual({
      bucket: "shape-artifacts",
      key: "assets/domain/invoice/1.2.0/package.tgz",
      versionId: "v-001",
      digest: input.source.digest,
    });
    expect(record.tags["shape:artifact-version-id"]).toBe("v-001");
    expect(record.tags["shape:artifact-bucket"]).toBe("shape-artifacts");
    expect(record.tags["shape:artifact-key"]).toBe(
      "assets/domain/invoice/1.2.0/package.tgz",
    );
  });

  it("keeps native records native while preserving the artifact sidecar", () => {
    const input = asset("SKILL");
    const record = serializeRegistryRecord(input, {
      recordType: "SKILL",
      descriptor: {
        data: '{"name":"invoice-review"}',
        dataSchemaVersion: "1.0",
        additionalData: {
          skillMd: {
            data: "# Invoice review",
            dataSchemaVersion: "1.0",
          },
        },
      },
    });

    expect(record.recordType).toBe("SKILL");
    expect(record.descriptors.agentSkillsDefinition).toBeDefined();
    expect(record.descriptors.custom).toBeUndefined();
    expect(record.artifact.versionId).toBe("v-001");
  });

  it("fetches the requested S3 version and fails closed on digest mismatch", async () => {
    const input = asset();
    const record = serializeRegistryRecord(input);
    const reader = {
      async getObject(request: {
        bucket: string;
        key: string;
        versionId: string;
      }) {
        expect(request.versionId).toBe("v-001");
        return {
          versionId: request.versionId,
          body: "immutable artifact bytes",
        };
      },
    };

    const resolved = await fetchExactS3Artifact(record.artifact, reader);
    expect(new TextDecoder().decode(resolved.bytes)).toBe(
      "immutable artifact bytes",
    );
    await expect(
      fetchExactS3Artifact(
        { ...record.artifact, digest: sha256Bytes("different") },
        reader,
      ),
    ).rejects.toMatchObject({ code: "E_DIGEST_MISMATCH" });
  });

  it("does not mistake a validated SHA-256 digest for an account identifier", () => {
    const digest =
      "sha256:f6577158ef45803e3673919e82b0b63a255450183395a9ba5a04047c46988b03";
    expect(
      resolveExactS3Artifact({
        uri: "s3://shape-artifacts/assets/evaluations/1.0.0/bundle.json?versionId=v-002",
        immutableRef: "versionId:v-002",
        digest,
      }),
    ).toMatchObject({ digest });
  });

  it("still rejects account identifiers in artifact location fields", () => {
    expect(() =>
      resolveExactS3Artifact({
        uri: "s3://shape-000000000000/assets/domain/bundle.json?versionId=v-003",
        immutableRef: "versionId:v-003",
        digest: sha256Bytes("artifact"),
      }),
    ).toThrow(/E_ACCOUNT_IDENTIFIER/);
  });
});
