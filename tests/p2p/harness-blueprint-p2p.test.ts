import { readFile, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { loadShapeSchemas } from "../../packages/core/dist/index.js";

const ROOT = resolve(
  "assets",
  "p2p",
  "harness-blueprint-p2p-exception-resolution",
);
const RECIPES_ROOT = join(ROOT, "recipes");
const BLUEPRINT_REF = "harness-blueprint.p2p-exception-resolution@1.0.1";
const COMPONENT_REFS = [
  "skill.invoice-exception-triage@1.0.1",
  "mcp.sap-odata-p2p@1.0.1",
  "domain-pack.p2p-v1@1.0.1",
  "evaluation-pack.invoice-exception-v1@1.0.1",
  "policy-pack.p2p-writeback-v1@1.0.1",
  "delivery-guide.partner-fde-harness-steering@1.0.1",
  "decision-record.three-way-match-tolerance@1.0.1",
] as const;
const RECIPE_IDS = {
  ADAPT: "recipe.p2p-exception-resolution.adapt",
  BOOTSTRAP: "recipe.p2p-exception-resolution.bootstrap",
  EXTEND: "recipe.p2p-exception-resolution.extend",
} as const;

interface Component {
  assetRef: string;
  purpose: string;
  required: boolean;
}

interface Placement {
  assetRef: string;
  onConflict: string;
  sourcePath: string;
  strategy: string;
  targetPath: string;
}

interface Handoff {
  execution: string;
  operation: string;
  tool: string;
  workingDirectory: string;
}

interface Validation {
  checkId: string;
  required: boolean;
  target: string;
  validator: string;
}

interface Recipe {
  blueprintRef: string;
  components: Component[];
  handoffs: Handoff[];
  mode: keyof typeof RECIPE_IDS;
  placements: Placement[];
  recipeId: string;
  schemaVersion: string;
  validations: Validation[];
  version: string;
}

interface AssetMetadata {
  activationRecipeRefs: string[];
  dataBoundary: {
    customerDataIncluded: boolean;
    customerIdentifiersIncluded: boolean;
    sanitizedForReuse: boolean;
  };
  dependencies: string[];
  kind: string;
  name: string;
  proof: {
    baselineEvaluation?: string;
    enforcement: string;
  };
  publicationState: "PUBLISHED";
  recordType: string;
  schemaVersion: string;
  version: string;
}

async function loadJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

async function loadRecipes(): Promise<Recipe[]> {
  const files = (await readdir(RECIPES_ROOT)).sort();
  return Promise.all(
    files.map((file) => loadJson<Recipe>(join(RECIPES_ROOT, file))),
  );
}

async function listFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(path)));
    } else if (entry.isFile()) {
      files.push(path);
    }
  }
  return files.sort();
}

describe("M5 P2P harness blueprint", () => {
  it("publishes one complete reusable asset template", async () => {
    const metadata = await loadJson<AssetMetadata>(
      join(ROOT, "asset-template.json"),
    );
    const schemas = await loadShapeSchemas();
    const validation = schemas.validate("shape.asset.v1", {
      ...metadata,
      source: {
        uri: "s3://shape-template/blueprint?versionId=template-version",
        immutableRef: "versionId:template-version",
        digest: `sha256:${"0".repeat(64)}`,
        ...(metadata as unknown as { source: object }).source,
      },
    });

    expect(validation.valid).toBe(true);
    expect(validation.diagnostics).toEqual([]);
    expect(metadata).toMatchObject({
      schemaVersion: "shape.asset.v1",
      kind: "HARNESS_BLUEPRINT",
      recordType: "CUSTOM",
      name: "p2p-exception-resolution",
      version: "1.0.1",
      publicationState: "PUBLISHED",
      dependencies: [...COMPONENT_REFS],
      proof: {
        baselineEvaluation: "evaluation-pack.invoice-exception-v1@1.0.1",
        enforcement: "GATED",
      },
      dataBoundary: {
        customerDataIncluded: false,
        customerIdentifiersIncluded: false,
        sanitizedForReuse: true,
      },
    });
    expect(metadata.activationRecipeRefs).toEqual([
      `${RECIPE_IDS.BOOTSTRAP}@1.0.1`,
      `${RECIPE_IDS.EXTEND}@1.0.1`,
      `${RECIPE_IDS.ADAPT}@1.0.1`,
    ]);
  });

  it("contains exactly three strict activation recipes", async () => {
    expect((await readdir(RECIPES_ROOT)).sort()).toEqual([
      "adapt.json",
      "bootstrap.json",
      "extend.json",
    ]);

    const schemas = await loadShapeSchemas();
    const recipes = await loadRecipes();
    for (const recipe of recipes) {
      const validation = schemas.validate("shape.activation-recipe.v1", recipe);
      expect(validation.valid, recipe.recipeId).toBe(true);
      expect(validation.diagnostics, recipe.recipeId).toEqual([]);
      expect(recipe.schemaVersion).toBe("shape.activation-recipe.v1");
      expect(recipe.blueprintRef).toBe(BLUEPRINT_REF);
      expect(recipe.recipeId).toBe(RECIPE_IDS[recipe.mode]);
      expect(recipe.version).toBe("1.0.1");
    }
    expect(recipes.map((recipe) => recipe.mode).sort()).toEqual([
      "ADAPT",
      "BOOTSTRAP",
      "EXTEND",
    ]);
  });

  it("uses the exact M5 component graph in every activation mode", async () => {
    const bindings = await loadJson<{
      blueprintRef: string;
      components: Record<string, string>;
    }>(join(ROOT, "template/config/component-bindings.json"));
    expect(bindings.blueprintRef).toBe(BLUEPRINT_REF);
    expect(Object.values(bindings.components)).toEqual([...COMPONENT_REFS]);

    for (const recipe of await loadRecipes()) {
      expect(recipe.components.map(({ assetRef }) => assetRef)).toEqual([
        ...COMPONENT_REFS,
      ]);
      expect(recipe.components.every(({ required }) => required)).toBe(true);
      expect(
        recipe.placements.every(
          ({ onConflict }) => onConflict === "STAGE_FOR_REVIEW",
        ),
      ).toBe(true);
    }
  });

  it("provides a realistic AgentCore project template and resolvable placement sources", async () => {
    const requiredTemplateFiles = [
      "template/agentcore/agentcore.json",
      "template/agentcore/aws-targets.json",
      "template/app/P2PExceptionAgent/__init__.py",
      "template/app/P2PExceptionAgent/main.py",
      "template/app/P2PExceptionAgent/orchestration.py",
      "template/app/P2PExceptionAgent/settings.py",
      "template/app/P2PExceptionAgent/pyproject.toml",
      "template/config/component-bindings.json",
      "template/config/p2p-evaluation.json",
      "template/config/p2p-writeback-policy.json",
      "template/config/sap-odata-p2p.json",
      "template/tests/test_contract.py",
    ];
    for (const file of requiredTemplateFiles) {
      expect((await stat(join(ROOT, file))).isFile(), file).toBe(true);
    }

    const assetRoots: Record<string, string> = {
      [BLUEPRINT_REF]: ROOT,
      "skill.invoice-exception-triage@1.0.1": resolve(
        "assets/p2p/skill-invoice-exception-triage",
      ),
      "mcp.sap-odata-p2p@1.0.1": resolve("assets/p2p/mcp-sap-odata-p2p"),
      "domain-pack.p2p-v1@1.0.1": resolve("assets/p2p/domain-pack-p2p-v1"),
      "evaluation-pack.invoice-exception-v1@1.0.1": resolve(
        "assets/p2p/evaluation-pack-invoice-exception-v1",
      ),
      "policy-pack.p2p-writeback-v1@1.0.1": resolve(
        "assets/p2p/policy-pack-p2p-writeback-v1",
      ),
      "delivery-guide.partner-fde-harness-steering@1.0.1": resolve(
        "assets/p2p/delivery-guide-partner-fde-harness-steering",
      ),
      "decision-record.three-way-match-tolerance@1.0.1": resolve(
        "assets/p2p/decision-record-three-way-match-tolerance",
      ),
    };
    for (const recipe of await loadRecipes()) {
      for (const placement of recipe.placements) {
        const assetRoot = assetRoots[placement.assetRef];
        expect(assetRoot, placement.assetRef).toBeDefined();
        expect(
          (await stat(join(assetRoot!, placement.sourcePath))).isFile(),
          `${recipe.mode}: ${placement.assetRef}/${placement.sourcePath}`,
        ).toBe(true);
      }
    }

    const agentcore = await loadJson<{
      $schema: string;
      managedBy: string;
      runtimes: Array<{
        codeLocation: string;
        entrypoint: string;
        runtimeVersion: string;
      }>;
      datasets: unknown[];
      capacityProviders: unknown[];
      payments: unknown[];
    }>(join(ROOT, "template/agentcore/agentcore.json"));
    expect(agentcore.$schema).toBe(
      "https://schema.agentcore.aws.dev/v1/agentcore.json",
    );
    expect(agentcore.managedBy).toBe("CDK");
    expect(agentcore.runtimes[0]).toMatchObject({
      entrypoint: "main.py",
      codeLocation: "app/P2PExceptionAgent/",
      runtimeVersion: "PYTHON_3_12",
    });
    expect(agentcore.datasets).toEqual([]);
    expect(agentcore.capacityProviders).toEqual([]);
    expect(agentcore.payments).toEqual([]);
  });

  it("extends the existing-customer fixture by staging conflicts and preserving local controls", async () => {
    const extend = (await loadRecipes()).find(({ mode }) => mode === "EXTEND")!;
    const history = await loadJson<{
      commits: Array<{ files: Array<{ target: string }> }>;
    }>(resolve("fixtures/existing-customer/history.json"));
    const existingFiles = new Set(
      history.commits.flatMap(({ files }) => files.map(({ target }) => target)),
    );
    const existingTargets = extend.placements.filter(({ targetPath }) =>
      existingFiles.has(targetPath),
    );

    expect(existingTargets.map(({ targetPath }) => targetPath)).toEqual([
      "agentcore/agentcore.json",
    ]);
    expect(
      existingTargets.every(
        ({ onConflict }) => onConflict === "STAGE_FOR_REVIEW",
      ),
    ).toBe(true);

    const protectedCustomerFiles = [
      ".github/workflows/release.yml",
      "evaluations/customer-overlay/cases.json",
      "infra/bin/app.ts",
      "infra/lib/customer-foundation-stack.ts",
      "skills/customer-invoice-review/SKILL.md",
    ];
    expect(
      extend.placements
        .map(({ targetPath }) => targetPath)
        .filter((target) => protectedCustomerFiles.includes(target)),
    ).toEqual([]);
    expect(
      extend.validations.find(
        ({ target }) => target === "evaluations/customer-overlay/cases.json",
      ),
    ).toMatchObject({
      validator: "customer-file-unchanged",
      required: true,
    });
  });

  it("hands native AgentCore lifecycle and evaluation operations to the operator", async () => {
    const extend = (await loadRecipes()).find(({ mode }) => mode === "EXTEND")!;
    expect(extend.handoffs).toEqual(
      ["validate", "package", "deploy", "run-eval"].map((operation) => ({
        tool: "agentcore",
        operation,
        workingDirectory: ".",
        execution: "OPERATOR_REQUIRED",
      })),
    );

    for (const recipe of await loadRecipes()) {
      expect(
        recipe.handoffs.every(
          ({ execution }) => execution === "OPERATOR_REQUIRED",
        ),
      ).toBe(true);
    }
  });

  it("contains no account/customer identifiers or executable deployment path", async () => {
    const files = await listFiles(ROOT);
    const textFiles = files.filter(
      (file) => !file.endsWith("artifact-manifest.json"),
    );
    const content = (
      await Promise.all(textFiles.map((file) => readFile(file, "utf8")))
    ).join("\n");

    expect(content).not.toMatch(/\b\d{12}\b/);
    expect(content).not.toMatch(/\barn:(?:aws|aws-us-gov|aws-cn):/);
    expect(content).not.toMatch(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/);
    expect(content).not.toMatch(/\bsubnet-[0-9a-f]{8,}\b/i);
    expect(content).not.toMatch(/\bsg-[0-9a-f]{8,}\b/i);
    expect(content).not.toMatch(/\b[a-z0-9.-]+\.(?:internal|corp|local)\b/i);
    expect(
      files.some((file) => /\.(?:sh|bash|zsh|ps1|bat|cmd)$/i.test(file)),
    ).toBe(false);

    const recipes = await loadRecipes();
    expect(
      recipes
        .flatMap(({ handoffs }) => handoffs)
        .filter(({ operation }) => operation === "deploy"),
    ).toHaveLength(3);
    expect(
      recipes
        .flatMap(({ handoffs }) => handoffs)
        .every(({ execution }) => execution === "OPERATOR_REQUIRED"),
    ).toBe(true);
  });

  it("keeps publication location and digest out of the reusable source template", async () => {
    const template = await loadJson<Record<string, unknown>>(
      join(ROOT, "asset-template.json"),
    );
    expect(template.source).toEqual({
      license: "MIT-0",
      provenance: "ORIGINAL",
    });
    await expect(stat(join(ROOT, "asset-metadata.json"))).rejects.toThrow();
    await expect(stat(join(ROOT, "artifact-manifest.json"))).rejects.toThrow();
  });
});
