import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import {
  applyActivation,
  assetRef,
  buildArtifactBundle,
  canonicalizeJson,
  detectManifestModifications,
  inspectCustomer,
  loadManifest,
  loadShapeSchemas,
  planActivation,
  sha256File,
  type ActivationRecipe,
  type CustomerBaseline,
  type SelectedAsset,
  type ShapeAsset,
} from "../../packages/core/dist/index.js";

interface ContinuityFixture {
  repoRoot: string;
  baseline: CustomerBaseline;
  blueprint: SelectedAsset;
  extension: SelectedAsset;
  configuration: SelectedAsset;
  recipe: ActivationRecipe;
}

function git(repoRoot: string, args: string[]): string {
  const result = spawnSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout);
  }
  return result.stdout.trim();
}

async function generateCustomerRepository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "shape-m4-continuity-"));
  const repoRoot = join(root, "customer-repository");
  git(root, ["clone", "--quiet", "--local", pristineRepositoryRoot, repoRoot]);
  return repoRoot;
}

let pristineRepositoryRoot: string;

async function createPristineCustomerRepository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "shape-m4-pristine-"));
  const repoRoot = join(root, "customer-repository");
  const result = spawnSync(
    process.execPath,
    [resolve("scripts/create-customer-fixture.mjs"), repoRoot],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout);
  }
  return repoRoot;
}

function description(name: string): string {
  return `${name} supplies customer-independent delivery material with explicit ownership, compatibility, limitations, integrity metadata, and non-destructive activation guidance.`;
}

async function selectedAsset(options: {
  root: string;
  kind: ShapeAsset["kind"];
  name: string;
}): Promise<SelectedAsset> {
  const version = "1.0.0";
  const asset: ShapeAsset = {
    schemaVersion: "shape.asset.v1",
    kind: options.kind,
    recordType: options.kind === "SKILL" ? "SKILL" : "CUSTOM",
    name: options.name,
    displayName: options.name.replaceAll("-", " "),
    version,
    owner: {
      primary: "delivery-engineering",
      secondary: "platform-engineering",
    },
    tier: "VERIFIED",
    description: description(options.name),
    changelog: [
      {
        version,
        date: "2026-09-21",
        change: "Introduced the first customer-independent fixture version.",
        authorAlias: "delivery-engineering",
      },
    ],
    source: {
      uri: `https://artifacts.example.org/${options.name}/releases/${version}`,
      immutableRef: `release-${version}`,
      digest: (await buildArtifactBundle(options.root)).digest,
      license: "MIT-0",
      provenance: "ORIGINAL",
    },
    applicability: {
      useCaseFamilies: ["document-operations"],
      businessTasks: ["invoice-review"],
      compatibleTargets: ["agentcore-project"],
      prerequisites: ["An existing customer-owned repository"],
      incompatibleWhen: ["The customer does not permit source activation"],
    },
    dependencies: [],
    activationRecipeRefs: ["recipe.customer-continuity.extend@1.0.0"],
    proof: {
      enforcement: "DOCUMENTED",
      knownLimitations: [
        "The asset does not replace customer identity, network, observability, or release controls.",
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
  return {
    asset,
    artifactRoot: options.root,
    explicitlySelected: true,
  };
}

async function createContinuityFixture(): Promise<ContinuityFixture> {
  const repoRoot = await generateCustomerRepository();
  const artifactRoot = await mkdtemp(join(tmpdir(), "shape-m4-assets-"));
  const blueprintRoot = join(artifactRoot, "blueprint");
  const extensionRoot = join(artifactRoot, "extension");
  const configurationRoot = join(artifactRoot, "configuration");

  await mkdir(blueprintRoot, { recursive: true });
  await mkdir(join(extensionRoot, "shared"), { recursive: true });
  await mkdir(join(extensionRoot, "skills", "partner-exception-triage"), {
    recursive: true,
  });
  await mkdir(join(configurationRoot, "agentcore"), { recursive: true });
  await mkdir(join(configurationRoot, "app", "existing_agent"), {
    recursive: true,
  });

  await writeFile(
    join(blueprintRoot, "blueprint.json"),
    `${JSON.stringify({ mode: "EXTEND", target: "agentcore-project" })}\n`,
  );
  await writeFile(
    join(extensionRoot, "shared", "README.md"),
    await readFile(join(repoRoot, "README.md"), "utf8"),
  );
  await writeFile(
    join(extensionRoot, "skills", "partner-exception-triage", "SKILL.md"),
    "# Partner exception triage\n\nEscalate uncertain invoice exceptions for human review.\n",
  );
  await writeFile(
    join(configurationRoot, "agentcore", "agentcore.json"),
    `${JSON.stringify(
      {
        proposal:
          "Add reusable partner components to the existing AgentCore project.",
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(configurationRoot, "app", "existing_agent", "main.py"),
    "def handler(payload: dict) -> dict:\n    return {'status': 'partner-proposal'}\n",
  );

  const blueprint = await selectedAsset({
    root: blueprintRoot,
    kind: "HARNESS_BLUEPRINT",
    name: "customer-continuity",
  });
  const extension = await selectedAsset({
    root: extensionRoot,
    kind: "SKILL",
    name: "partner-exception-triage",
  });
  const configuration = await selectedAsset({
    root: configurationRoot,
    kind: "POLICY_PACK",
    name: "customer-project-configuration",
  });

  const recipe: ActivationRecipe = {
    schemaVersion: "shape.activation-recipe.v1",
    recipeId: "recipe.customer-continuity.extend",
    version: "1.0.0",
    description:
      "Extends an existing customer AgentCore repository while preserving its delivery foundation and staging every incompatible change for review.",
    blueprintRef: assetRef(blueprint.asset),
    mode: "EXTEND",
    components: [
      {
        assetRef: assetRef(extension.asset),
        required: true,
        purpose:
          "Adds reusable instructions while preserving existing customer-owned assets.",
      },
      {
        assetRef: assetRef(configuration.asset),
        required: true,
        purpose:
          "Proposes reviewed changes to existing AgentCore application configuration.",
      },
    ],
    placements: [
      {
        assetRef: assetRef(extension.asset),
        sourcePath: "shared/README.md",
        targetPath: "README.md",
        strategy: "COPY",
        onConflict: "STAGE_FOR_REVIEW",
      },
      {
        assetRef: assetRef(extension.asset),
        sourcePath: "skills/partner-exception-triage/SKILL.md",
        targetPath: "skills/partner-exception-triage/SKILL.md",
        strategy: "COPY",
        onConflict: "STAGE_FOR_REVIEW",
      },
      {
        assetRef: assetRef(configuration.asset),
        sourcePath: "agentcore/agentcore.json",
        targetPath: "agentcore/agentcore.json",
        strategy: "MERGE_JSON",
        onConflict: "STAGE_FOR_REVIEW",
      },
      {
        assetRef: assetRef(configuration.asset),
        sourcePath: "app/existing_agent/main.py",
        targetPath: "app/existing_agent/main.py",
        strategy: "COPY",
        onConflict: "STAGE_FOR_REVIEW",
      },
      {
        assetRef: assetRef(extension.asset),
        sourcePath: "optional/not-supported.md",
        targetPath: "docs/not-supported.md",
        strategy: "COPY",
        onConflict: "STAGE_FOR_REVIEW",
      },
    ],
    requiredInputs: [],
    validations: [
      {
        checkId: "agentcore-project",
        validator: "agentcore-validate",
        target: "agentcore/agentcore.json",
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
    allowlist: [
      "README.md",
      "package.json",
      "cdk.json",
      "infra/**/*.ts",
      ".github/workflows/*.yml",
      "agentcore/*.json",
      "app/**/*.py",
      "skills/**/*",
      "evaluations/**/*",
    ],
    confirmedByAlias: "platform-owner",
    useCaseAlias: "invoice-review",
    declared: {
      deliveryPipelines: [
        {
          alias: "primary-pipeline",
          system: "github-actions",
          requiredGateAliases: ["quality-gate", "security-review"],
          confidence: "OBSERVED",
        },
      ],
      networkZones: [
        {
          alias: "primary-network",
          access: "RESTRICTED_EGRESS",
          confidence: "DECLARED",
        },
      ],
      identityPatterns: [
        {
          alias: "service-workload",
          pattern: "WORKLOAD_IDENTITY",
          confidence: "DECLARED",
        },
      ],
      integrationEndpoints: [
        {
          alias: "finance-system",
          interface: "REST",
          capabilityAliases: ["read-invoice", "submit-review"],
          confidence: "DECLARED",
        },
      ],
      customerRules: [
        {
          ruleId: "preserve-foundation",
          statement:
            "Existing customer network identity observability and release controls must be retained",
          confidence: "DECLARED",
        },
      ],
    },
  });

  return {
    repoRoot,
    baseline,
    blueprint,
    extension,
    configuration,
    recipe,
  };
}

describe("M4 existing-customer continuity", () => {
  beforeAll(async () => {
    pristineRepositoryRoot = await createPristineCustomerRepository();
  }, 15_000);

  it("generates a clean repository with realistic history and an existing foundation", async () => {
    const repoRoot = await generateCustomerRepository();

    expect(git(repoRoot, ["rev-list", "--count", "HEAD"])).toBe("4");
    expect(
      git(repoRoot, [
        "log",
        "--format=%s",
        "--follow",
        "--",
        "agentcore/agentcore.json",
      ]).split("\n"),
    ).toEqual([
      "Add customer evaluation overlay",
      "Add initial AgentCore runtime project",
    ]);
    expect(git(repoRoot, ["status", "--short"])).toBe("");

    await expect(
      stat(join(repoRoot, "infra/lib/customer-foundation-stack.ts")),
    ).resolves.toBeDefined();
    await expect(
      stat(join(repoRoot, ".github/workflows/release.yml")),
    ).resolves.toBeDefined();
    await expect(
      stat(join(repoRoot, "skills/customer-invoice-review/SKILL.md")),
    ).resolves.toBeDefined();
    await expect(
      stat(join(repoRoot, "evaluations/customer-overlay/cases.json")),
    ).resolves.toBeDefined();
  });

  it("builds a scoped baseline from observed and declared customer facts", async () => {
    const fixture = await createContinuityFixture();
    const schemas = await loadShapeSchemas();

    expect(
      schemas.validate("shape.customer-baseline.v1", fixture.baseline).valid,
    ).toBe(true);
    expect(fixture.baseline.infrastructure).toEqual([
      { alias: "primary-iac", system: "CDK", confidence: "OBSERVED" },
    ]);
    expect(fixture.baseline.deliveryPipelines[0]).toMatchObject({
      system: "github-actions",
      requiredGateAliases: ["quality-gate", "security-review"],
    });
    expect(fixture.baseline.agentPlatforms).toEqual([
      {
        alias: "primary-runtime",
        type: "AGENTCORE",
        confidence: "OBSERVED",
      },
    ]);
    expect(fixture.baseline.networkZones).toContainEqual({
      alias: "primary-network",
      access: "RESTRICTED_EGRESS",
      confidence: "DECLARED",
    });
    expect(fixture.baseline.identityPatterns).toContainEqual({
      alias: "service-workload",
      pattern: "WORKLOAD_IDENTITY",
      confidence: "DECLARED",
    });
    expect(fixture.baseline.observability).toEqual([
      {
        alias: "distributed-tracing",
        system: "OPENTELEMETRY",
        confidence: "OBSERVED",
      },
      {
        alias: "runtime-telemetry",
        system: "CLOUDWATCH",
        confidence: "OBSERVED",
      },
    ]);
    expect(fixture.baseline.existingAssets.map((asset) => asset.kind)).toEqual(
      expect.arrayContaining(["EVALUATION", "PROJECT", "SKILL"]),
    );
    expect(fixture.baseline.customerCatalogs).toEqual([]);
    expect(fixture.baseline.completenessDisclaimer).toContain(
      "does not claim complete discovery",
    );
  });

  it("classifies and applies EXTEND without replacing the customer foundation", async () => {
    const fixture = await createContinuityFixture();
    const selectedAssets = [
      fixture.blueprint,
      fixture.extension,
      fixture.configuration,
    ];
    const plan = await planActivation({
      repoRoot: fixture.repoRoot,
      baseline: fixture.baseline,
      selectedAssets,
      recipe: fixture.recipe,
      mode: "EXTEND",
    });
    const repeated = await planActivation({
      repoRoot: fixture.repoRoot,
      baseline: fixture.baseline,
      selectedAssets: [...selectedAssets].reverse(),
      recipe: fixture.recipe,
      mode: "EXTEND",
    });
    const schemas = await loadShapeSchemas();

    expect(canonicalizeJson(plan)).toBe(canonicalizeJson(repeated));
    expect(schemas.validate("shape.activation-plan.v1", plan).valid).toBe(true);
    expect(plan.actions.map((action) => action.classification)).toEqual(
      expect.arrayContaining([
        "REUSE_EXISTING",
        "CONFIGURE_EXISTING",
        "ADD_NEW",
        "REVIEW_CONFLICT",
        "UNSUPPORTED",
      ]),
    );

    const protectedPaths = [
      ".github/workflows/release.yml",
      "agentcore/agentcore.json",
      "app/existing_agent/main.py",
      "evaluations/customer-overlay/cases.json",
      "infra/lib/customer-foundation-stack.ts",
      "skills/customer-invoice-review/SKILL.md",
    ];
    const before = new Map<string, string>();
    for (const path of protectedPaths) {
      before.set(path, await sha256File(join(fixture.repoRoot, path)));
    }

    const result = await applyActivation({
      repoRoot: fixture.repoRoot,
      plan,
      recipe: fixture.recipe,
      selectedAssets,
      confirm: true,
      activatedAt: "2026-09-21T18:00:00Z",
      actorAlias: "partner-fde",
      executionMode: "AUTOMATION",
    });

    expect(result.written).toEqual([
      "skills/partner-exception-triage/SKILL.md",
    ]);
    expect(result.reused).toEqual(["README.md"]);
    expect(result.staged).toEqual([
      `.shape/staging/${plan.planId}/agentcore/agentcore.json`,
      `.shape/staging/${plan.planId}/app/existing_agent/main.py`,
    ]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]?.targetPath).toBe("docs/not-supported.md");

    for (const path of protectedPaths) {
      expect(await sha256File(join(fixture.repoRoot, path))).toBe(
        before.get(path),
      );
    }
    expect(git(fixture.repoRoot, ["diff", "--name-only"])).toBe("");
    expect(git(fixture.repoRoot, ["rev-list", "--count", "HEAD"])).toBe("4");

    const manifest = await loadManifest(fixture.repoRoot);
    expect(
      schemas.validate("shape.activation-manifest.v1", manifest).valid,
    ).toBe(true);
    expect(manifest.entries).toHaveLength(2);
    expect(
      manifest.entries.every(
        (entry) =>
          entry.provenance.origin === "PARTNER_ASSET" &&
          entry.provenance.originAssetRef === entry.assetRef,
      ),
    ).toBe(true);
    expect(
      manifest.entries.find(
        (entry) => entry.assetRef === assetRef(fixture.extension.asset),
      )?.state,
    ).toBe("UNCHANGED");
    expect(
      manifest.entries.find(
        (entry) => entry.assetRef === assetRef(fixture.configuration.asset),
      )?.state,
    ).toBe("CONFLICT_STAGED");

    await writeFile(
      join(fixture.repoRoot, "skills/partner-exception-triage/SKILL.md"),
      "# Customer-adapted exception triage\n",
    );
    const modified = await detectManifestModifications(fixture.repoRoot);
    expect(
      modified.find(
        (entry) => entry.assetRef === assetRef(fixture.extension.asset),
      )?.state,
    ).toBe("CUSTOMER_MODIFIED");
  });

  it("treats customer Registry presence as local context, not automatic selection", async () => {
    const fixture = await createContinuityFixture();
    const selectedAssets = [
      fixture.blueprint,
      fixture.extension,
      fixture.configuration,
    ];
    const withoutRegistry = await planActivation({
      repoRoot: fixture.repoRoot,
      baseline: fixture.baseline,
      selectedAssets,
      recipe: fixture.recipe,
      mode: "EXTEND",
    });
    const withCustomerRegistry: CustomerBaseline = {
      ...fixture.baseline,
      customerCatalogs: [
        {
          alias: "customer-catalog",
          type: "AGENT_REGISTRY",
          authorization: "AWS_IAM",
          approvedRecordCount: 2,
          recordTypes: ["GATEWAY", "SKILL"],
          confidence: "OBSERVED",
        },
      ],
    };
    const withRegistry = await planActivation({
      repoRoot: fixture.repoRoot,
      baseline: withCustomerRegistry,
      selectedAssets,
      recipe: fixture.recipe,
      mode: "EXTEND",
    });

    expect(withRegistry.baselineRef).not.toBe(withoutRegistry.baselineRef);
    expect(withRegistry.assetRefs).toEqual(withoutRegistry.assetRefs);
    expect(withRegistry.actions).toEqual(withoutRegistry.actions);
    expect(
      withRegistry.assetRefs.some((ref) => ref.startsWith("customer.")),
    ).toBe(false);
  });
});
