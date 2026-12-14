import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  applyActivation,
  buildArtifactBundle,
  assetRef,
  canonicalizeJson,
  checkUpstream,
  createPartnerEvent,
  detectManifestModifications,
  inspectCustomer,
  loadManifest,
  planActivation,
  preparePromotion,
  recordProof,
  sha256Bytes,
  type ActivationMode,
  type ActivationRecipe,
  type CustomerBaseline,
  type SelectedAsset,
  type ShapeAsset,
} from "../../packages/core/dist/index.js";

interface Fixture {
  root: string;
  repoRoot: string;
  blueprint: SelectedAsset;
  skill: SelectedAsset;
  recipe: ActivationRecipe;
  baseline: CustomerBaseline;
}

function description(subject: string): string {
  return `${subject} provides reusable, customer-independent delivery material with explicit ownership, applicability, validation evidence, limitations, and conflict-safe activation guidance.`;
}

function makeAsset(options: {
  kind: ShapeAsset["kind"];
  name: string;
  digest: string;
  tier?: ShapeAsset["tier"];
}): ShapeAsset {
  const version = "1.0.0";
  return {
    schemaVersion: "shape.asset.v1",
    kind: options.kind,
    recordType:
      options.kind === "SKILL"
        ? "SKILL"
        : options.kind === "MCP"
          ? "MCP"
          : options.kind === "AGENT"
            ? "AGENT"
            : "CUSTOM",
    name: options.name,
    displayName: options.name.replaceAll("-", " "),
    version,
    owner: {
      primary: "delivery-engineering",
      secondary: "platform-engineering",
    },
    tier: options.tier ?? "VERIFIED",
    description: description(options.name),
    changelog: [
      {
        version,
        date: "2026-09-21",
        change:
          "Introduced the first reusable and customer-independent version.",
        authorAlias: "delivery-engineering",
      },
    ],
    source: {
      uri: `https://artifacts.example.org/${options.name}/releases/${version}`,
      immutableRef: `release-${version}`,
      digest: options.digest,
      license: "MIT-0",
      provenance: "ORIGINAL",
    },
    applicability: {
      useCaseFamilies: ["document-operations"],
      businessTasks: ["document-review"],
      compatibleTargets: ["agent-project"],
      prerequisites: ["A customer-owned source repository"],
      incompatibleWhen: ["The customer does not permit reusable source assets"],
    },
    dependencies: [],
    activationRecipeRefs: ["recipe.foundation.extend@1.0.0"],
    proof: {
      enforcement: "DOCUMENTED",
      knownLimitations: [
        "The asset does not choose customer identity, network, or release controls.",
      ],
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

async function createFixture(
  mode: ActivationMode = "EXTEND",
): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "shape-workflow-"));
  const repoRoot = join(root, "customer-repo");
  const blueprintRoot = join(root, "blueprint");
  const skillRoot = join(root, "skill");
  await mkdir(join(repoRoot, "agent"), { recursive: true });
  await mkdir(blueprintRoot, { recursive: true });
  await mkdir(join(skillRoot, "skills", "document-review"), {
    recursive: true,
  });
  await writeFile(
    join(repoRoot, "package.json"),
    '{"dependencies":{"aws-cdk-lib":"2.270.0"}}\n',
  );
  await writeFile(
    join(repoRoot, "agent", "main.py"),
    "def handler():\n    pass\n",
  );
  await writeFile(
    join(blueprintRoot, "README.md"),
    "# Test blueprint\n\nFixture content for immutable artifact verification.\n",
  );
  await writeFile(
    join(skillRoot, "skills", "document-review", "SKILL.md"),
    "# Document review\n\nReview the supplied document and escalate uncertainty.\n",
  );

  const blueprintAsset = makeAsset({
    kind: "HARNESS_BLUEPRINT",
    name: "foundation",
    digest: (await buildArtifactBundle(blueprintRoot)).digest,
  });
  const skillAsset = makeAsset({
    kind: "SKILL",
    name: "document-review",
    digest: (await buildArtifactBundle(skillRoot)).digest,
  });
  const blueprint: SelectedAsset = {
    asset: blueprintAsset,
    artifactRoot: blueprintRoot,
    explicitlySelected: true,
  };
  const skill: SelectedAsset = {
    asset: skillAsset,
    artifactRoot: skillRoot,
    explicitlySelected: true,
  };
  const recipe: ActivationRecipe = {
    schemaVersion: "shape.activation-recipe.v1",
    recipeId: `recipe.foundation.${mode.toLowerCase()}`,
    version: "1.0.0",
    description:
      "Places a reusable skill into an existing customer-owned project while retaining native deployment control and staging every conflict for review.",
    blueprintRef: assetRef(blueprintAsset),
    mode,
    components: [
      {
        assetRef: assetRef(skillAsset),
        required: true,
        purpose:
          "Adds reusable document review instructions and escalation boundaries.",
      },
    ],
    placements: [
      {
        assetRef: assetRef(skillAsset),
        sourcePath: "skills/document-review/SKILL.md",
        targetPath: "skills/document-review/SKILL.md",
        strategy: "COPY",
        onConflict: "STAGE_FOR_REVIEW",
      },
    ],
    requiredInputs: [],
    validations: [
      {
        checkId: "skill-contract",
        validator: "skill-validator",
        target: "skills/document-review/SKILL.md",
        required: true,
      },
    ],
    handoffs: [
      {
        tool: "agentcore",
        operation: "validate",
        workingDirectory: ".",
        execution: "OPERATOR_REQUIRED",
      },
    ],
  };
  const baseline = inspectCustomer({
    repoRoot,
    allowlist: ["package.json", "agent/**/*.py"],
    confirmedByAlias: "platform-owner",
    useCaseAlias: "document-review",
  });
  return { root, repoRoot, blueprint, skill, recipe, baseline };
}

async function createPlan(fixture: Fixture) {
  return planActivation({
    repoRoot: fixture.repoRoot,
    baseline: fixture.baseline,
    selectedAssets: [fixture.skill, fixture.blueprint],
    recipe: fixture.recipe,
    mode: fixture.recipe.mode,
  });
}

describe("customer inspection and deterministic planning", () => {
  it("inspects only allowlisted repository files", async () => {
    const fixture = await createFixture();
    await writeFile(join(fixture.repoRoot, "not-authorized.txt"), "private\n");
    const baseline = inspectCustomer({
      repoRoot: fixture.repoRoot,
      allowlist: ["package.json"],
      confirmedByAlias: "platform-owner",
      useCaseAlias: "document-review",
    });
    expect(baseline.scope.repositoryPaths).toEqual(["package.json"]);
    expect(canonicalizeJson(baseline)).not.toContain("not-authorized");
  });

  it.each(["BOOTSTRAP", "EXTEND", "ADAPT"] as const)(
    "produces byte-identical deterministic %s plans",
    async (mode) => {
      const fixture = await createFixture(mode);
      const first = await createPlan(fixture);
      const second = await createPlan(fixture);
      const reordered = await planActivation({
        repoRoot: fixture.repoRoot,
        baseline: fixture.baseline,
        selectedAssets: [fixture.blueprint, fixture.skill],
        recipe: fixture.recipe,
        mode,
      });
      expect(first.planId).toBe(second.planId);
      expect(canonicalizeJson(first)).toBe(canonicalizeJson(second));
      expect(canonicalizeJson(first)).toBe(canonicalizeJson(reordered));
      expect(first.mode).toBe(mode);
      expect(first.dryRun).toBe(true);
    },
  );

  it("requires an explicit human selection for Community assets", async () => {
    const fixture = await createFixture();
    fixture.skill.asset.tier = "COMMUNITY";
    fixture.skill.explicitlySelected = false;
    await expect(createPlan(fixture)).rejects.toMatchObject({
      code: "E_COMMUNITY_REQUIRES_EXPLICIT_SELECTION",
    });
  });
});

describe("activation, manifest, proof, and upstream state", () => {
  it("writes a new file, records provenance, and detects customer modification", async () => {
    const fixture = await createFixture();
    const plan = await createPlan(fixture);
    const result = await applyActivation({
      repoRoot: fixture.repoRoot,
      plan,
      recipe: fixture.recipe,
      selectedAssets: [fixture.blueprint, fixture.skill],
      confirm: true,
      activatedAt: "2026-09-21T18:00:00Z",
      actorAlias: "partner-fde",
      executionMode: "AUTOMATION",
    });
    expect(result.written).toEqual(["skills/document-review/SKILL.md"]);
    const manifest = await loadManifest(fixture.repoRoot);
    expect(manifest.entries).toHaveLength(1);
    expect(manifest.entries[0]?.provenance.originAssetRef).toBe(
      assetRef(fixture.skill.asset),
    );

    await writeFile(
      join(fixture.repoRoot, "skills", "document-review", "SKILL.md"),
      "# Customer-modified skill\n",
    );
    const entries = await detectManifestModifications(fixture.repoRoot);
    expect(entries[0]?.state).toBe("CUSTOMER_MODIFIED");
  });

  it("stages a conflict and never overwrites customer work", async () => {
    const fixture = await createFixture();
    const target = join(
      fixture.repoRoot,
      "skills",
      "document-review",
      "SKILL.md",
    );
    await mkdir(join(fixture.repoRoot, "skills", "document-review"), {
      recursive: true,
    });
    await writeFile(target, "# Customer-owned skill\n");
    const plan = await createPlan(fixture);
    const result = await applyActivation({
      repoRoot: fixture.repoRoot,
      plan,
      recipe: fixture.recipe,
      selectedAssets: [fixture.blueprint, fixture.skill],
      confirm: true,
      activatedAt: "2026-09-21T18:00:00Z",
      actorAlias: "partner-fde",
      executionMode: "AUTOMATION",
    });
    expect(await readFile(target, "utf8")).toBe("# Customer-owned skill\n");
    expect(result.written).toEqual([]);
    expect(result.staged).toHaveLength(1);
    expect(
      await readFile(join(fixture.repoRoot, result.staged[0]!), "utf8"),
    ).toContain("Document review");
  });

  it("records proven status separately from activation", async () => {
    const fixture = await createFixture();
    const plan = await createPlan(fixture);
    await applyActivation({
      repoRoot: fixture.repoRoot,
      plan,
      recipe: fixture.recipe,
      selectedAssets: [fixture.blueprint, fixture.skill],
      confirm: true,
      activatedAt: "2026-09-21T18:00:00Z",
      actorAlias: "partner-fde",
      executionMode: "AUTOMATION",
    });
    const proof = await recordProof({
      repoRoot: fixture.repoRoot,
      assetRef: assetRef(fixture.skill.asset),
      planId: plan.planId,
      podAlias: "pod-north",
      engagementRef: "engagement-neutral",
      assessedAt: "2026-09-21T18:10:00Z",
      checks: [
        {
          checkId: "quality-gate",
          checkType: "EVALUATION",
          required: true,
          outcome: "PASS",
          observedValue: 0.93,
          threshold: 0.9,
          evidenceRef: sha256Bytes("local-evidence"),
        },
      ],
    });
    expect(proof.result).toBe("NOT_PROVEN");
    expect(proof.eligibleForPartnerEvidence).toBe(false);
  });

  it("allows a reasoned interactive digest override but makes proof ineligible", async () => {
    const fixture = await createFixture();
    const plan = await createPlan(fixture);
    await writeFile(
      join(fixture.skill.artifactRoot, "skills", "document-review", "SKILL.md"),
      "# Locally reviewed update\n",
    );
    await expect(
      applyActivation({
        repoRoot: fixture.repoRoot,
        plan,
        recipe: fixture.recipe,
        selectedAssets: [fixture.blueprint, fixture.skill],
        confirm: true,
        activatedAt: "2026-09-21T18:00:00Z",
        actorAlias: "partner-fde",
        executionMode: "AUTOMATION",
        force: {
          interactive: true,
          reason: "Operator reviewed the local source change.",
        },
      }),
    ).rejects.toMatchObject({ code: "E_FORCE_NOT_INTERACTIVE" });

    await applyActivation({
      repoRoot: fixture.repoRoot,
      plan,
      recipe: fixture.recipe,
      selectedAssets: [fixture.blueprint, fixture.skill],
      confirm: true,
      activatedAt: "2026-09-21T18:00:00Z",
      actorAlias: "partner-fde",
      executionMode: "INTERACTIVE",
      force: {
        interactive: true,
        reason: "Operator reviewed the local source change.",
      },
    });
    const proof = await recordProof({
      repoRoot: fixture.repoRoot,
      assetRef: assetRef(fixture.skill.asset),
      planId: plan.planId,
      podAlias: "pod-north",
      engagementRef: "engagement-neutral",
      assessedAt: "2026-09-21T18:10:00Z",
      checks: [
        {
          checkId: "quality-gate",
          checkType: "EVALUATION",
          required: true,
          outcome: "PASS",
          evidenceRef: sha256Bytes("local-evidence"),
        },
      ],
    });
    expect(proof.result).toBe("INELIGIBLE");
    expect(proof.eligibleForPartnerEvidence).toBe(false);
  });

  it("reports upstream state without modifying the repository", async () => {
    const fixture = await createFixture();
    const plan = await createPlan(fixture);
    await applyActivation({
      repoRoot: fixture.repoRoot,
      plan,
      recipe: fixture.recipe,
      selectedAssets: [fixture.blueprint, fixture.skill],
      confirm: true,
      activatedAt: "2026-09-21T18:00:00Z",
      actorAlias: "partner-fde",
      executionMode: "AUTOMATION",
    });
    const before = await stat(
      join(fixture.repoRoot, ".shape", "activation-manifest.json"),
    );
    const report = await checkUpstream({
      repoRoot: fixture.repoRoot,
      currentAssets: [
        {
          name: "skill.document-review",
          version: "1.1.0",
          status: "CURRENT",
        },
      ],
    });
    const after = await stat(
      join(fixture.repoRoot, ".shape", "activation-manifest.json"),
    );
    expect(report.entries[0]?.state).toBe("SUPERSEDED");
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });
});

describe("customer-safe promotion and partner events", () => {
  it("prepares only explicit reusable source paths", async () => {
    const fixture = await createFixture();
    const syntheticRoot = join(fixture.root, "synthetic-reproduction");
    await mkdir(join(syntheticRoot, "generalized"), { recursive: true });
    await writeFile(
      join(syntheticRoot, "generalized", "rule.md"),
      "# General rule\n\nEscalate when required evidence is absent.\n",
    );
    const candidate = await preparePromotion({
      repoRoot: fixture.repoRoot,
      candidateDir: ".shape/promotion/candidate-one",
      asset: fixture.skill.asset,
      proposedVersion: "1.1.0",
      sourcePaths: ["generalized/rule.md"],
      preparedAt: "2026-09-21T18:30:00Z",
      preparedByAlias: "partner-builder",
      reproduction: "SYNTHETIC",
      syntheticRoot,
      scope: "REUSABLE",
    });
    expect(candidate.files.map((file) => file.path)).toEqual([
      "generalized/rule.md",
    ]);
    expect(candidate.assetRef).toBe("skill.document-review@1.1.0");
  });

  it("rejects customer-specific promotion and high-overlap Verified duplicates", async () => {
    const fixture = await createFixture();
    await writeFile(
      join(fixture.repoRoot, "generalized.md"),
      "Neutral material\n",
    );
    await expect(
      preparePromotion({
        repoRoot: fixture.repoRoot,
        candidateDir: ".shape/promotion/customer",
        asset: fixture.skill.asset,
        proposedVersion: "1.1.0",
        sourcePaths: ["generalized.md"],
        preparedAt: "2026-09-21T18:30:00Z",
        preparedByAlias: "partner-builder",
        reproduction: "SYNTHETIC",
        scope: "CUSTOMER_SPECIFIC",
      }),
    ).rejects.toMatchObject({ code: "E_CUSTOMER_SPECIFIC" });

    const duplicate = structuredClone(fixture.skill.asset);
    duplicate.name = "document-review-existing";
    await expect(
      preparePromotion({
        repoRoot: fixture.repoRoot,
        candidateDir: ".shape/promotion/duplicate",
        asset: fixture.skill.asset,
        proposedVersion: "1.1.0",
        sourcePaths: ["generalized.md"],
        preparedAt: "2026-09-21T18:30:00Z",
        preparedByAlias: "partner-builder",
        reproduction: "PARTNER_OWNED",
        scope: "REUSABLE",
        catalogAssets: [duplicate],
      }),
    ).rejects.toMatchObject({ code: "E_CONFLICT" });
  });

  it("creates a deterministic, boundary-safe lifecycle event", () => {
    const input = {
      eventType: "SHAPE.AssetActivated" as const,
      occurredAt: "2026-09-21T18:00:00Z",
      assetRef: "skill.document-review@1.0.0",
      podAlias: "pod-north",
      engagementRef: "engagement-neutral",
      source: "SHAPE_CLI" as const,
      activationMode: "EXTEND" as const,
    };
    expect(createPartnerEvent(input)).toEqual(createPartnerEvent(input));
    expect(() =>
      createPartnerEvent({
        ...input,
        engagementRef: "000000000000",
      }),
    ).toThrow(/E_ACCOUNT_IDENTIFIER/);
  });
});
