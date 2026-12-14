import { mkdir, mkdtemp, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  canonicalizeJson,
  digestTargetPaths,
  preparePromotion,
  recordProof,
  sha256Bytes,
  type ActivationManifest,
  type ActivationManifestEntry,
  type PreparePromotionOptions,
  type ShapeAsset,
} from "../../packages/core/dist/index.js";

const TARGET_PATH = "skills/review/SKILL.md";
const ASSET_REF = "skill.review@1.0.0";
const PLAN_ID = "plan-proof-safety";

function makeAsset(): ShapeAsset {
  return {
    schemaVersion: "shape.asset.v1",
    kind: "SKILL",
    recordType: "SKILL",
    name: "review",
    displayName: "review",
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
        date: "2026-09-21",
        change: "Introduced reusable review guidance.",
        authorAlias: "delivery-engineering",
      },
    ],
    source: {
      uri: "https://artifacts.example.org/review/releases/1.0.0",
      immutableRef: "release-1.0.0",
      digest: sha256Bytes("review-source"),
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
    activationRecipeRefs: ["recipe.review.extend@1.0.0"],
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

async function createProofFixture(
  state: ActivationManifestEntry["state"] = "UNCHANGED",
): Promise<string> {
  const repoRoot = await mkdtemp(join(tmpdir(), "shape-proof-safety-"));
  await mkdir(join(repoRoot, "skills", "review"), { recursive: true });
  await mkdir(join(repoRoot, ".shape"), { recursive: true });
  await writeFile(
    join(repoRoot, TARGET_PATH),
    "# Review\n\nReusable instructions.\n",
  );
  const currentDigest = await digestTargetPaths(repoRoot, [TARGET_PATH]);
  const manifest: ActivationManifest = {
    schemaVersion: "shape.activation-manifest.v1",
    manifestRevision: 1,
    entries: [
      {
        sequence: 1,
        assetRef: ASSET_REF,
        recipeRef: "recipe.review.extend@1.0.0",
        sourceDigest: sha256Bytes("review-source"),
        currentDigest,
        targetPaths: [TARGET_PATH],
        planId: PLAN_ID,
        activatedAt: "2026-09-21T18:00:00Z",
        actorAlias: "partner-fde",
        state,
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

function proofOptions(repoRoot: string) {
  return {
    repoRoot,
    assetRef: ASSET_REF,
    planId: PLAN_ID,
    podAlias: "pod-north",
    engagementRef: "engagement-neutral",
    assessedAt: "2026-09-21T18:10:00Z",
    checks: [
      {
        checkId: "quality-gate",
        checkType: "EVALUATION" as const,
        required: true,
        outcome: "PASS" as const,
        evidenceRef: sha256Bytes("proof-evidence"),
      },
    ],
  };
}

function promotionOptions(
  repoRoot: string,
  overrides: Partial<PreparePromotionOptions> = {},
): PreparePromotionOptions {
  return {
    repoRoot,
    candidateDir: ".shape/promotion/candidate",
    asset: makeAsset(),
    proposedVersion: "1.1.0",
    sourcePaths: ["generalized/rule.md"],
    preparedAt: "2026-09-21T18:30:00Z",
    preparedByAlias: "partner-builder",
    reproduction: "PARTNER_OWNED",
    scope: "REUSABLE",
    ...overrides,
  };
}

describe("proof integrity", () => {
  it("rejects proof for a conflict-staged activation", async () => {
    const repoRoot = await createProofFixture("CONFLICT_STAGED");

    await expect(recordProof(proofOptions(repoRoot))).rejects.toMatchObject({
      code: "E_NOT_ACTIVATED",
    });
  });

  it("rejects proof when activated material was modified or removed", async () => {
    const modifiedRoot = await createProofFixture();
    await writeFile(join(modifiedRoot, TARGET_PATH), "# Customer change\n");
    await expect(recordProof(proofOptions(modifiedRoot))).rejects.toMatchObject(
      {
        code: "E_NOT_ACTIVATED",
      },
    );

    const missingRoot = await createProofFixture();
    await unlink(join(missingRoot, TARGET_PATH));
    await expect(recordProof(proofOptions(missingRoot))).rejects.toMatchObject({
      code: "E_NOT_ACTIVATED",
    });
  });

  it("does not prove a required numeric check below its threshold", async () => {
    const repoRoot = await createProofFixture();
    const proof = await recordProof({
      ...proofOptions(repoRoot),
      checks: [
        {
          ...proofOptions(repoRoot).checks[0]!,
          observedValue: 0.79,
          threshold: 0.8,
        },
      ],
    });

    expect(proof.result).toBe("NOT_PROVEN");
    expect(proof.eligibleForPartnerEvidence).toBe(false);
  });
});

describe("promotion source safety", () => {
  it.each(["file", "parent"] as const)(
    "rejects a source reached through a %s symlink",
    async (kind) => {
      const root = await mkdtemp(join(tmpdir(), "shape-promotion-safety-"));
      const repoRoot = join(root, "customer-repo");
      const outsideRoot = join(root, "outside");
      await mkdir(repoRoot, { recursive: true });
      await mkdir(outsideRoot, { recursive: true });
      await writeFile(join(outsideRoot, "rule.md"), "# Outside rule\n");

      if (kind === "file") {
        await mkdir(join(repoRoot, "generalized"), { recursive: true });
        await symlink(
          join(outsideRoot, "rule.md"),
          join(repoRoot, "generalized", "rule.md"),
        );
      } else {
        await symlink(outsideRoot, join(repoRoot, "generalized"), "dir");
      }

      await expect(
        preparePromotion(promotionOptions(repoRoot)),
      ).rejects.toMatchObject({ code: "E_UNSAFE_PROMOTION" });
    },
  );

  it("rejects sources under .shape", async () => {
    const repoRoot = await mkdtemp(join(tmpdir(), "shape-promotion-shape-"));
    await mkdir(join(repoRoot, ".shape"), { recursive: true });
    await writeFile(join(repoRoot, ".shape", "rule.md"), "# Internal state\n");

    await expect(
      preparePromotion(
        promotionOptions(repoRoot, { sourcePaths: [".shape/rule.md"] }),
      ),
    ).rejects.toMatchObject({ code: "E_UNSAFE_PROMOTION" });
  });

  it("requires a separate caller-supplied root for synthetic sources", async () => {
    const repoRoot = await mkdtemp(
      join(tmpdir(), "shape-promotion-synthetic-"),
    );
    await mkdir(join(repoRoot, "generalized"), { recursive: true });
    await writeFile(
      join(repoRoot, "generalized", "rule.md"),
      "# Customer repository rule\n",
    );

    await expect(
      preparePromotion(
        promotionOptions(repoRoot, { reproduction: "SYNTHETIC" }),
      ),
    ).rejects.toMatchObject({ code: "E_UNSAFE_PROMOTION" });
    await expect(
      preparePromotion(
        promotionOptions(repoRoot, {
          reproduction: "SYNTHETIC",
          syntheticRoot: repoRoot,
        }),
      ),
    ).rejects.toMatchObject({ code: "E_UNSAFE_PROMOTION" });
  });

  it("accepts synthetic material from a separate reproduction root", async () => {
    const root = await mkdtemp(join(tmpdir(), "shape-promotion-synthetic-"));
    const repoRoot = join(root, "customer-repo");
    const syntheticRoot = join(root, "synthetic-reproduction");
    await mkdir(repoRoot, { recursive: true });
    await mkdir(join(syntheticRoot, "generalized"), { recursive: true });
    await writeFile(
      join(syntheticRoot, "generalized", "rule.md"),
      "# Synthetic rule\n",
    );

    const candidate = await preparePromotion(
      promotionOptions(repoRoot, {
        reproduction: "SYNTHETIC",
        syntheticRoot,
      }),
    );

    expect(candidate.files.map((file) => file.path)).toEqual([
      "generalized/rule.md",
    ]);
  });
});
