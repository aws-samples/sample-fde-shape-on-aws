import { describe, expect, it } from "vitest";

import {
  sha256Bytes,
  validateAssetSemantics,
  type ShapeAsset,
} from "../../packages/core/dist/index.js";

function validAsset(): ShapeAsset {
  return {
    schemaVersion: "shape.asset.v1",
    kind: "DOMAIN_PACK",
    recordType: "CUSTOM",
    name: "document-domain",
    displayName: "Document Domain",
    version: "1.0.0",
    owner: {
      primary: "domain-engineering",
      secondary: "delivery-engineering",
    },
    tier: "COMMUNITY",
    description:
      "Provides a reusable domain vocabulary, validation expectations, known limitations, and customer-independent evidence for document operations.",
    changelog: [
      {
        version: "1.0.0",
        date: "2026-09-21",
        change: "Introduced the first reusable domain package.",
        authorAlias: "domain-engineering",
      },
    ],
    source: {
      uri: "https://artifacts.example.org/document-domain/releases/1.0.0",
      immutableRef: "release-1.0.0",
      digest: sha256Bytes("domain-pack"),
      license: "MIT-0",
      provenance: "ORIGINAL",
    },
    applicability: {
      useCaseFamilies: ["document-operations"],
      businessTasks: ["document-review"],
      compatibleTargets: ["agent-project"],
      prerequisites: [],
      incompatibleWhen: ["No domain validation is required"],
    },
    dependencies: [],
    activationRecipeRefs: [],
    proof: {
      enforcement: "DOCUMENTED",
      knownLimitations: ["The package does not contain customer terminology."],
    },
    dataBoundary: {
      customerDataIncluded: false,
      customerIdentifiersIncluded: false,
      sanitizedForReuse: true,
    },
    lineage: {
      derivedFrom: [],
      replaces: [],
      supersededBy: [],
    },
    publicationState: "PUBLISHED",
  };
}

describe("asset semantic validation", () => {
  it("accepts an immutable source represented by a URI and separate immutable reference", () => {
    expect(() => validateAssetSemantics(validAsset())).not.toThrow();
  });

  it.each([
    [
      "E_MUTABLE_SOURCE",
      (asset: ShapeAsset) => {
        asset.source.uri = "https://artifacts.example.org/repo@main";
      },
    ],
    [
      "E_GATED_WITHOUT_BASELINE",
      (asset: ShapeAsset) => {
        asset.proof.enforcement = "GATED";
      },
    ],
    [
      "E_NO_LIMITATIONS",
      (asset: ShapeAsset) => {
        asset.proof.knownLimitations = [];
      },
    ],
    [
      "E_CHANGELOG_HEAD_MISMATCH",
      (asset: ShapeAsset) => {
        asset.changelog[0]!.version = "0.9.0";
      },
    ],
    [
      "E_DESCRIPTION_LENGTH",
      (asset: ShapeAsset) => {
        asset.description = "Too short";
      },
    ],
    [
      "E_ENVELOPE_TOO_LARGE",
      (asset: ShapeAsset) => {
        asset.applicability.prerequisites = ["x".repeat(103_000)];
      },
    ],
  ])("raises named semantic error %s", (code, mutate) => {
    const asset = validAsset();
    mutate(asset);
    expect(() => validateAssetSemantics(asset)).toThrow(
      expect.objectContaining({ code }),
    );
  });
});
