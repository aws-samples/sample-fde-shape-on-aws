import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  applyActivation,
  assetRef,
  buildArtifactBundle,
  canonicalizeJson,
  executeVerifiedProof,
  GateRegistry,
  inspectCustomer,
  planActivation,
} from "../../packages/core/dist/index.js";

export async function createDocumentCatalog(root, version = "1.0.0") {
  const artifactRoot = join(root, `document-policy-${version}`);
  await mkdir(artifactRoot, { recursive: true });
  await writeFile(
    join(artifactRoot, "policy.json"),
    JSON.stringify({ maxAgeDays: version === "1.0.0" ? 30 : 14 }),
  );
  await writeFile(
    join(artifactRoot, "DECISION.md"),
    "# Evidence freshness\n\nContext: document review needs a bounded freshness rule.\nDecision: use an explicit age limit, never infer freshness from a missing date.\nAlternative rejected: accept every retrieved document.\nLimit: this is a synthetic document-review rule, not regulatory guidance.\n",
  );
  const { digest } = await buildArtifactBundle(artifactRoot);
  const asset = {
    schemaVersion: "shape.asset.v1",
    kind: "com.partner.document-rule",
    recordType: "CUSTOM",
    name: "evidence-freshness",
    displayName: "Document evidence freshness",
    version,
    owner: { primary: "partner-curator", secondary: "partner-platform" },
    tier: "VERIFIED",
    description:
      "Reusable document freshness policy and its decision rationale, with an explicit age limit, ownership, known limitations and a partner-supplied deterministic validation adapter.",
    changelog: [
      {
        version,
        date: "2026-11-15",
        change: "Versioned synthetic freshness policy and decision rationale.",
        authorAlias: "partner-curator",
      },
    ],
    source: {
      uri: `https://artifacts.example.org/document-policy/${version}`,
      immutableRef: `release-${version}`,
      digest,
      license: "MIT-0",
      provenance: version === "1.0.0" ? "ORIGINAL" : "GENERALIZED",
    },
    applicability: {
      useCaseFamilies: ["document-review"],
      businessTasks: ["evidence-freshness"],
      compatibleTargets: ["com.partner.document-runtime"],
      prerequisites: ["A dated evidence record"],
      incompatibleWhen: [
        "The workflow needs a different approved freshness policy",
      ],
    },
    dependencies: [],
    activationRecipeRefs: [`recipe.document-review.extend@${version}`],
    proof: {
      enforcement: "DOCUMENTED",
      knownLimitations: [
        "Synthetic rules require domain-owner approval before real use.",
      ],
    },
    dataBoundary: {
      customerDataIncluded: false,
      customerIdentifiersIncluded: false,
      sanitizedForReuse: true,
    },
    lineage: {
      derivedFrom:
        version === "1.0.0"
          ? []
          : ["com.partner.document-rule.evidence-freshness@1.0.0"],
      replaces: [],
      supersededBy: [],
    },
    publicationState: "PUBLISHED",
  };
  const blueprint = {
    ...asset,
    kind: "HARNESS_BLUEPRINT",
    name: "document-review",
    recordType: "CUSTOM",
  };
  return { asset, blueprint, artifactRoot };
}

export async function prepareDocumentEngagement(repoRoot, catalog) {
  await mkdir(repoRoot, { recursive: true });
  await writeFile(
    join(repoRoot, "README.md"),
    "Existing synthetic document-review repository.\n",
    { flag: "wx" },
  ).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  const selectedAssets = [catalog.asset, catalog.blueprint].map((asset) => ({
    asset,
    artifactRoot: catalog.artifactRoot,
    explicitlySelected: true,
  }));
  const ref = assetRef(catalog.asset);
  const recipe = {
    schemaVersion: "shape.activation-recipe.v1",
    recipeId: "recipe.document-review.extend",
    version: catalog.asset.version,
    description:
      "Extend an existing document-review repository with a selected partner-owned policy and rationale.",
    blueprintRef: assetRef(catalog.blueprint),
    mode: "EXTEND",
    components: [
      {
        assetRef: ref,
        required: true,
        purpose: "Retain freshness policy and rationale",
      },
    ],
    placements: ["policy.json", "DECISION.md"].map((path) => ({
      assetRef: ref,
      sourcePath: path,
      targetPath: `document-review/${path}`,
      strategy: "COPY",
      onConflict: "STAGE_FOR_REVIEW",
    })),
    requiredInputs: [],
    validations: [
      {
        checkId: "document-freshness",
        validator: "partner-document-validator",
        target: "document-review/policy.json",
        required: true,
      },
    ],
    handoffs: [],
  };
  const baseline = inspectCustomer({
    repoRoot,
    allowlist: ["README.md"],
    confirmedByAlias: "fixture-owner",
    useCaseAlias: "document-review",
  });
  const plan = await planActivation({
    repoRoot,
    baseline,
    selectedAssets,
    recipe,
    mode: "EXTEND",
  });
  return { repoRoot, selectedAssets, recipe, plan, assetRef: ref };
}

export async function activateDocumentEngagement(prepared) {
  return applyActivation({
    ...prepared,
    confirm: true,
    activatedAt: new Date().toISOString(),
    actorAlias: "fixture-owner",
    executionMode: "AUTOMATION",
  });
}

export function documentGateRegistry() {
  return new GateRegistry([
    {
      id: "partner-document-validator",
      version: "1.0.0",
      evidenceMode: "LOCAL_DETERMINISTIC",
      async execute(context) {
        const policy = JSON.parse(
          await readFile(
            join(context.repoRoot, "document-review/policy.json"),
            "utf8",
          ),
        );
        const fixture = JSON.parse(
          await readFile(join(context.repoRoot, "fixture.json"), "utf8"),
        );
        // Actual output comes from executing the policy, not copying expected output.
        const actual =
          Number.isFinite(fixture.ageDays) &&
          fixture.ageDays <= policy.maxAgeDays
            ? "ACCEPT"
            : "REVIEW";
        const outcome = actual === fixture.expected ? "PASS" : "FAIL";
        return {
          outcome,
          evidence: Buffer.from(
            canonicalizeJson({
              runId: context.runId,
              policy,
              fixture,
              actual,
              outcome,
            }),
          ),
        };
      },
    },
  ]);
}

export async function proveDocumentEngagement(prepared, options) {
  return executeVerifiedProof(
    {
      repoRoot: prepared.repoRoot,
      assetRef: prepared.assetRef,
      planId: prepared.plan.planId,
      runId: options.runId,
      podAlias: options.podAlias ?? "pod-alpha",
      engagementRef: options.engagementRef,
      assessedAt: new Date().toISOString(),
      overlayPaths: ["fixture.json"],
      ...(options.adaptationRef
        ? { adaptationRef: options.adaptationRef }
        : {}),
      gates: [{ adapterId: "partner-document-validator", required: true }],
    },
    documentGateRegistry(),
  );
}
