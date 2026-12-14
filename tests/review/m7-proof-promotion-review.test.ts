import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  canonicalizeJson,
  deriveProvenEvent,
  digestTargetPaths,
  preparePromotion,
  recordProof,
  sha256Bytes,
  UUID_NAMESPACE_URL,
  uuidV5,
  type ActivationManifest,
  type PreparePromotionOptions,
  type ShapeAsset,
} from "../../packages/core/dist/index.js";

const ASSET_REF = "skill.review-gate@1.0.0";
const TARGET_PATH = "skills/review-gate/SKILL.md";
const TARGET_CONTENT = "# Review gate\n\nReusable instructions.\n";
const PLAN_ID = uuidV5("m7-proof-review-plan", UUID_NAMESPACE_URL);

async function proofFixture(): Promise<string> {
  const repoRoot = await mkdtemp(join(tmpdir(), "shape-m7-proof-review-"));
  await mkdir(join(repoRoot, "skills", "review-gate"), { recursive: true });
  await mkdir(join(repoRoot, ".shape"), { recursive: true });
  await writeFile(join(repoRoot, TARGET_PATH), TARGET_CONTENT);
  const manifest: ActivationManifest = {
    schemaVersion: "shape.activation-manifest.v1",
    manifestRevision: 1,
    entries: [
      {
        sequence: 1,
        assetRef: ASSET_REF,
        recipeRef: "recipe.review-gate.extend@1.0.0",
        sourceDigest: sha256Bytes("source"),
        currentDigest: await digestTargetPaths(repoRoot, [TARGET_PATH]),
        targetPaths: [TARGET_PATH],
        planId: PLAN_ID,
        activatedAt: "2026-09-27T20:00:00Z",
        actorAlias: "partner-fde",
        state: "UNCHANGED",
        digestVerification: { status: "VERIFIED" },
        provenance: {
          origin: "PARTNER_ASSET",
          originAssetRef: ASSET_REF,
          appliedPlanId: PLAN_ID,
        },
      },
    ],
  };
  await writeFile(
    join(repoRoot, ".shape", "activation-manifest.json"),
    `${canonicalizeJson(manifest)}\n`,
  );
  return repoRoot;
}

function proofOptions(repoRoot: string, observedValue: number) {
  return {
    repoRoot,
    assetRef: ASSET_REF,
    planId: PLAN_ID,
    podAlias: "pod-north",
    engagementRef: "eng-a1b2c3d4",
    assessedAt: "2026-09-27T20:10:00Z",
    checks: [
      {
        checkId: "quality-gate",
        checkType: "EVALUATION" as const,
        required: true,
        outcome: "PASS" as const,
        metricAlias: "quality-score",
        observedValue,
        threshold: 0.8,
        evidenceRef: sha256Bytes("proof-evidence"),
      },
    ],
  };
}

function promotionAsset(): ShapeAsset {
  return {
    schemaVersion: "shape.asset.v1",
    kind: "SKILL",
    recordType: "SKILL",
    name: "review-gate",
    displayName: "review gate",
    version: "1.0.0",
    owner: {
      primary: "delivery-engineering",
      secondary: "platform-engineering",
    },
    tier: "VERIFIED",
    description:
      "Reusable review guidance with explicit ownership, applicability, validation evidence, limitations, integrity metadata, and conflict-safe activation guidance.",
    changelog: [
      {
        version: "1.0.0",
        date: "2026-09-27",
        change: "Introduced reusable review guidance.",
        authorAlias: "delivery-engineering",
      },
    ],
    source: {
      uri: "https://artifacts.example.org/review-gate/releases/1.0.0",
      immutableRef: "release-1.0.0",
      digest: sha256Bytes("source"),
      license: "MIT-0",
      provenance: "ORIGINAL",
    },
    applicability: {
      useCaseFamilies: ["document-operations"],
      businessTasks: ["document-review"],
      compatibleTargets: ["agent-project"],
      prerequisites: ["A source repository"],
      incompatibleWhen: ["Reusable source assets are not permitted"],
    },
    dependencies: [],
    activationRecipeRefs: ["recipe.review-gate.extend@1.0.0"],
    proof: {
      enforcement: "DOCUMENTED",
      knownLimitations: ["The asset does not select deployment controls."],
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

describe("M7 proof review", () => {
  it("keeps threshold evaluation consistent through proof-event derivation", async () => {
    const repoRoot = await proofFixture();
    const attestation = await recordProof(proofOptions(repoRoot, 0.79));

    expect(attestation.result).toBe("NOT_PROVEN");
    expect(
      deriveProvenEvent(attestation, { source: "SHAPE_CLI" }),
    ).toMatchObject({
      eventType: "SHAPE.AssetProven",
      proofResult: "NOT_PROVEN",
    });
  });

  it("does not upgrade an operator-reported threshold score to verified proof", async () => {
    const repoRoot = await proofFixture();
    const attestation = await recordProof(proofOptions(repoRoot, 0.8));

    expect(attestation.result).toBe("NOT_PROVEN");
    expect(attestation.eligibleForPartnerEvidence).toBe(false);
    expect(
      deriveProvenEvent(attestation, { source: "SHAPE_CLI" }),
    ).toMatchObject({ proofResult: "NOT_PROVEN" });
    const { attestationId: _id, ...body } = attestation;
    const fabricated = {
      ...body,
      eligibleForPartnerEvidence: true,
    };
    expect(() =>
      deriveProvenEvent(
        {
          ...fabricated,
          attestationId: uuidV5(
            canonicalizeJson(fabricated),
            UUID_NAMESPACE_URL,
          ),
        },
        { source: "SHAPE_CLI" },
      ),
    ).toThrow(/inconsistent/);
  });

  it.each(["file", "parent"] as const)(
    "rejects proof when an activated target is replaced by a %s symlink",
    async (kind) => {
      const repoRoot = await proofFixture();
      const outsideRoot = await mkdtemp(join(tmpdir(), "shape-m7-outside-"));
      await writeFile(join(outsideRoot, "SKILL.md"), TARGET_CONTENT);

      if (kind === "file") {
        await unlink(join(repoRoot, TARGET_PATH));
        await symlink(
          join(outsideRoot, "SKILL.md"),
          join(repoRoot, TARGET_PATH),
        );
      } else {
        await rm(join(repoRoot, "skills", "review-gate"), {
          recursive: true,
        });
        await symlink(
          outsideRoot,
          join(repoRoot, "skills", "review-gate"),
          "dir",
        );
      }

      await expect(
        recordProof(proofOptions(repoRoot, 0.9)),
      ).rejects.toMatchObject({ code: "E_NOT_ACTIVATED" });
    },
  );
});

describe("M7 promotion path review", () => {
  it("rejects a promotion candidate directory reached through a symlink", async () => {
    const root = await mkdtemp(join(tmpdir(), "shape-m7-promotion-review-"));
    const repoRoot = join(root, "customer-repo");
    const outsideRoot = join(root, "outside");
    await mkdir(join(repoRoot, "generalized"), { recursive: true });
    await mkdir(join(repoRoot, ".shape"), { recursive: true });
    await mkdir(outsideRoot, { recursive: true });
    await writeFile(
      join(repoRoot, "generalized", "rule.md"),
      "# General rule\n",
    );
    await symlink(outsideRoot, join(repoRoot, ".shape", "promotion"), "dir");

    const options: PreparePromotionOptions = {
      repoRoot,
      candidateDir: ".shape/promotion/candidate",
      asset: promotionAsset(),
      proposedVersion: "1.1.0",
      sourcePaths: ["generalized/rule.md"],
      preparedAt: "2026-09-27T20:30:00Z",
      preparedByAlias: "partner-builder",
      reproduction: "PARTNER_OWNED",
      scope: "REUSABLE",
    };
    await expect(preparePromotion(options)).rejects.toMatchObject({
      code: "E_UNSAFE_PROMOTION",
    });
  });
});
