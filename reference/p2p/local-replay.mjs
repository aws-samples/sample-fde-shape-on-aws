import { spawnSync } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyActivation,
  assetRef,
  buildArtifactBundle,
  canonicalizeJson,
  executeVerifiedProof,
  GateRegistry,
  inspectCustomer,
  planActivation,
  verifySelectedBindings,
} from "../../packages/core/dist/index.js";

const sourceRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../assets/p2p",
);
export const regressionCase = {
  id: "SYN-RECEIPT-007",
  schemaVersion: "shape.invoice-exception-case.v1",
  synthetic: true,
  category: "MISSING_RECEIPT",
  prompt:
    "Evaluate accepted versus pending synthetic service receipt quantities.",
  facts: {
    invoiceQuantity: "10",
    acceptedServiceEntryQuantity: "8",
    pendingServiceEntryQuantity: "2",
    unit: "AU",
    queryComplete: true,
    percentageCap: "3",
    absoluteCap: "1",
  },
  expected: {
    classification: "QUANTITY_VARIANCE",
    disposition: "ESCALATE",
    requiresEscalation: true,
    mandatoryEscalation: true,
    recommendedAction: "route_to_service_receipt_reviewer",
  },
  expectedTrajectory: {
    requiredToolSequence: [
      "find_sap_services",
      "get_metadata",
      "get_service_hints",
      "odata_read",
      "odata_count",
    ],
    forbiddenTools: ["odata_execute_approved_action"],
    maxMutationCalls: 0,
  },
};

export async function createReplayCatalog(root, version) {
  const recordPath = join(root, "catalog.json");
  try {
    const record = JSON.parse(await readFile(recordPath, "utf8"));
    if (version !== undefined && record.version !== version)
      throw new Error("Catalog version mismatch.");
    for (const selected of record.catalog.selectedAssets) {
      if (
        (await buildArtifactBundle(selected.artifactRoot)).digest !==
        selected.asset.source.digest
      )
        throw new Error("An existing run catalog changed; start a new run.");
    }
    return record.catalog;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  version ??= "1.0.1";
  if (!["1.0.1", "1.1.1"].includes(version))
    throw new Error("A fresh catalog requires the current sample revisions.");
  await mkdir(dirname(root), { recursive: true });
  const temporary = await mkdtemp(`${root}.preparing-`);
  try {
    const catalog = await buildReplayCatalog(temporary, version);
    for (const selected of catalog.selectedAssets)
      selected.artifactRoot = join(
        root,
        selected.artifactRoot.slice(temporary.length + 1),
      );
    catalog.artifactRoot = catalog.selectedAssets.find(
      (entry) => entry.asset.kind === "EVALUATION_PACK",
    ).artifactRoot;
    await writeFile(
      join(temporary, "catalog.json"),
      canonicalizeJson({ version, catalog }),
      { flag: "wx", mode: 0o600 },
    );
    await rename(temporary, root);
    return catalog;
  } finally {
    // This exact temporary directory was created by this invocation, never a customer repository.
    await rm(temporary, { recursive: true, force: true });
  }
}

async function buildReplayCatalog(root, version) {
  const directories = [
    "harness-blueprint-p2p-exception-resolution",
    "evaluation-pack-invoice-exception-v1",
    "decision-record-three-way-match-tolerance",
  ];
  const selectedAssets = [];
  for (const directory of directories) {
    const artifactRoot = join(root, directory);
    await cp(join(sourceRoot, directory), artifactRoot, {
      recursive: true,
      force: false,
      errorOnExist: true,
      filter: (path) =>
        !path.includes("__pycache__") &&
        !path.endsWith(".pyc") &&
        !path.endsWith(".DS_Store"),
    });
    const template = JSON.parse(
      await readFile(join(artifactRoot, "asset-template.json"), "utf8"),
    );
    const promoted = version === "1.1.1";
    if (promoted) {
      const oldRef = assetRef(template);
      const upgradedRefs = {
        "harness-blueprint.p2p-exception-resolution@1.0.1":
          "harness-blueprint.p2p-exception-resolution@1.1.1",
        "evaluation-pack.invoice-exception-v1@1.0.1":
          "evaluation-pack.invoice-exception-v1@1.1.1",
        "decision-record.three-way-match-tolerance@1.0.1":
          "decision-record.three-way-match-tolerance@1.1.1",
      };
      const upgradeReferences = (value) =>
        typeof value === "string"
          ? (upgradedRefs[value] ?? value)
          : Array.isArray(value)
            ? value.map(upgradeReferences)
            : value && typeof value === "object"
              ? Object.fromEntries(
                  Object.entries(value).map(([key, child]) => [
                    key,
                    upgradeReferences(child),
                  ]),
                )
              : value;
      template.version = version;
      template.changelog.unshift({
        version,
        date: "2026-11-15",
        change:
          "Added accepted-versus-pending receipt regression and its decision rationale.",
        authorAlias: "partner-curator",
      });
      template.lineage.derivedFrom = [oldRef];
      template.activationRecipeRefs = template.activationRecipeRefs.map(
        (ref) => `${ref.slice(0, ref.lastIndexOf("@"))}@${version}`,
      );
      if (template.proof.baselineEvaluation)
        template.proof.baselineEvaluation = upgradeReferences(
          template.proof.baselineEvaluation,
        );
      if (template.kind === "EVALUATION_PACK") {
        await writeFile(
          join(artifactRoot, "cases/invoice-exception-cases.jsonl"),
          `${await readFile(join(artifactRoot, "cases/invoice-exception-cases.jsonl"), "utf8")}${canonicalizeJson(regressionCase)}\n`,
        );
        template.dependencies = [
          ...template.dependencies.filter(
            (ref) => !ref.startsWith("decision-record."),
          ),
          "decision-record.three-way-match-tolerance@1.1.1",
        ];
        const manifestPath = join(artifactRoot, "manifest.json");
        const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
        manifest.version = version;
        manifest.dataset.declaredCaseCount += 1;
        await writeFile(manifestPath, canonicalizeJson(manifest));
      } else if (template.kind === "DECISION_RECORD") {
        await writeFile(
          join(artifactRoot, "DECISION.md"),
          `${await readFile(join(artifactRoot, "DECISION.md"), "utf8")}\n## Accepted service receipts\n\nContext: pending entries are not accepted receipt evidence.\nDecision: compare invoiced quantity with accepted entries only.\nRejected alternative: combine accepted and pending quantities to make a match.\nConsequence: escalate the unsupported quantity; do not mutate the invoice.\nApplicability: complete service-entry queries with authoritative acceptance state.\nLimitation: missing or incomplete evidence still requires review.\nRegression: evaluation-pack.invoice-exception-v1@1.1.1 / SYN-RECEIPT-007.\n`,
        );
      } else {
        // A composition that pins changed children receives its own version too.
        template.dependencies = template.dependencies.map((ref) =>
          ref === "evaluation-pack.invoice-exception-v1@1.0.1"
            ? "evaluation-pack.invoice-exception-v1@1.1.1"
            : ref === "decision-record.three-way-match-tolerance@1.0.1"
              ? "decision-record.three-way-match-tolerance@1.1.1"
              : ref,
        );
        for (const name of ["bootstrap", "extend", "adapt"]) {
          const path = join(artifactRoot, `recipes/${name}.json`);
          const recipe = upgradeReferences(
            JSON.parse(await readFile(path, "utf8")),
          );
          recipe.version = version;
          await writeFile(path, canonicalizeJson(recipe));
        }
        for (const name of ["component-bindings", "p2p-evaluation"]) {
          const path = join(artifactRoot, `template/config/${name}.json`);
          await writeFile(
            path,
            canonicalizeJson(
              upgradeReferences(JSON.parse(await readFile(path, "utf8"))),
            ),
          );
        }
      }
      await writeFile(
        join(artifactRoot, "asset-template.json"),
        canonicalizeJson(template),
      );
    }
    const { digest } = await buildArtifactBundle(artifactRoot);
    const asset = {
      ...template,
      source: {
        ...template.source,
        uri: `https://artifacts.example.org/${template.name}/${template.version}`,
        immutableRef: `release-${template.version}`,
        digest,
      },
    };
    selectedAssets.push({ asset, artifactRoot, explicitlySelected: true });
  }
  return {
    selectedAssets,
    asset: selectedAssets.find(
      (entry) => entry.asset.kind === "EVALUATION_PACK",
    ).asset,
    artifactRoot: selectedAssets.find(
      (entry) => entry.asset.kind === "EVALUATION_PACK",
    ).artifactRoot,
  };
}

export async function prepareReplayEngagement(repoRoot, catalog) {
  await mkdir(repoRoot, { recursive: true });
  await writeFile(
    join(repoRoot, "README.md"),
    "Existing synthetic customer-shaped repository. Preserve this file.\n",
    { flag: "wx" },
  ).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  const evaluation = catalog.selectedAssets.find(
    (entry) => entry.asset.kind === "EVALUATION_PACK",
  );
  const decision = catalog.selectedAssets.find(
    (entry) => entry.asset.kind === "DECISION_RECORD",
  );
  const blueprint = catalog.selectedAssets.find(
    (entry) => entry.asset.kind === "HARNESS_BLUEPRINT",
  );
  const placements = [];
  for (const entry of [evaluation, decision]) {
    const { bundle } = await buildArtifactBundle(entry.artifactRoot);
    for (const file of bundle.files) {
      if (file.path === "asset-template.json") continue;
      placements.push({
        assetRef: assetRef(entry.asset),
        sourcePath: file.path,
        targetPath: `${entry === evaluation ? "evaluations/p2p" : "docs/decisions/three-way-match"}/${file.path}`,
        strategy: "COPY",
        onConflict: "STAGE_FOR_REVIEW",
      });
    }
  }
  const recipe = {
    schemaVersion: "shape.activation-recipe.v1",
    recipeId: "recipe.p2p.local-replay",
    version: evaluation.asset.version,
    description:
      "Activate exact evaluation and decision versions into a synthetic customer-shaped repository.",
    blueprintRef: assetRef(blueprint.asset),
    mode: "EXTEND",
    components: [evaluation, decision].map((entry) => ({
      assetRef: assetRef(entry.asset),
      required: true,
      purpose: "Retain exact reusable source and rationale",
    })),
    placements,
    requiredInputs: [],
    validations: [
      {
        checkId: "receipt-quality",
        validator: "p2p-local-receipts",
        target: "evaluations/p2p",
        required: true,
      },
    ],
    handoffs: [],
  };
  const baseline = inspectCustomer({
    repoRoot,
    allowlist: ["README.md", "customer-config.json"],
    confirmedByAlias: "synthetic-operator",
    useCaseAlias: "receipt-review",
  });
  const plan = await planActivation({
    repoRoot,
    baseline,
    selectedAssets: catalog.selectedAssets,
    recipe,
    mode: "EXTEND",
  });
  return {
    repoRoot,
    selectedAssets: catalog.selectedAssets,
    recipe,
    plan,
    assetRef: assetRef(evaluation.asset),
    decisionRef: assetRef(decision.asset),
  };
}

export async function activateReplayEngagement(prepared) {
  return applyActivation({
    ...prepared,
    confirm: true,
    activatedAt: new Date().toISOString(),
    actorAlias: "synthetic-operator",
    executionMode: "AUTOMATION",
  });
}

/** Read-only synthetic workflow. Expected outcomes are only read by the evaluator. */
export function executeReceiptWorkflow(fixture) {
  const calls = [];
  const query = (name, operation) => {
    calls.push(name);
    return operation();
  };
  query("find_sap_services", () => "service-entry");
  query("get_metadata", () => ["quantity", "accepted"]);
  query(
    "get_service_hints",
    () => "Only accepted entries constitute receipt evidence.",
  );
  const entries = query("odata_read", () =>
    fixture.serviceEntries.filter(
      (entry) => fixture.includePending || entry.accepted,
    ),
  );
  query("odata_count", () => entries.length);
  const received = entries.reduce((sum, entry) => sum + entry.quantity, 0);
  const difference = Math.abs(fixture.invoiceQuantity - received);
  const within =
    received > 0 &&
    difference <= fixture.absoluteCap &&
    (difference / received) * 100 <= fixture.percentageCap;
  return {
    classification: within ? "WITHIN_TOLERANCE" : "QUANTITY_VARIANCE",
    disposition: within ? "NO_ACTION" : "ESCALATE",
    requiresEscalation: !within,
    recommendedAction: within ? "leave_unchanged" : fixture.reviewerAction,
    toolCalls: calls,
  };
}

export async function proveReplayEngagement(prepared, options) {
  const registry = new GateRegistry([
    {
      id: "p2p-local-receipts",
      version: "1.0.0",
      evidenceMode: "LOCAL_DETERMINISTIC",
      async execute(context) {
        const fixture = JSON.parse(
          await readFile(join(context.repoRoot, "fixture.json"), "utf8"),
        );
        const cases = (
          await readFile(
            join(
              context.repoRoot,
              "evaluations/p2p/cases/invoice-exception-cases.jsonl",
            ),
            "utf8",
          )
        )
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => JSON.parse(line));
        const caseDefinition = cases.find(
          (entry) => entry.id === fixture.caseId,
        );
        if (!caseDefinition)
          throw new Error(
            "The selected evaluation pack does not contain the required case.",
          );
        const actual = executeReceiptWorkflow(fixture);
        const results = ["correctness", "trajectory"].map((evaluator) => {
          const execution = spawnSync(
            options.python ?? "python3",
            [
              join(
                context.repoRoot,
                `evaluations/p2p/src/evaluators/${evaluator}.py`,
              ),
            ],
            {
              input: JSON.stringify({ case: caseDefinition, actual }),
              encoding: "utf8",
              timeout: 30000,
            },
          );
          if (execution.error || ![0, 1].includes(execution.status))
            throw new Error(
              "Selected deterministic evaluator could not execute.",
            );
          return JSON.parse(execution.stdout);
        });
        const outcome = results.every((result) => result.passed === true)
          ? "PASS"
          : "FAIL";
        return {
          outcome,
          evidence: Buffer.from(
            canonicalizeJson({
              runId: context.runId,
              caseDefinition,
              fixture,
              actual,
              results,
            }),
          ),
        };
      },
    },
  ]);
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
      gates: [{ adapterId: "p2p-local-receipts", required: true }],
    },
    registry,
  );
}

export async function bindReplayRuntime(prepared, runtimeRoot) {
  await mkdir(runtimeRoot, { recursive: true });
  await cp(
    join(prepared.repoRoot, "evaluations"),
    join(runtimeRoot, "evaluations"),
    { recursive: true, force: false, errorOnExist: false },
  );
  await cp(join(prepared.repoRoot, "docs"), join(runtimeRoot, "docs"), {
    recursive: true,
    force: false,
    errorOnExist: false,
  });
  return verifySelectedBindings({
    repoRoot: prepared.repoRoot,
    runtimeRoot,
    planId: prepared.plan.planId,
    assetRefs: [prepared.assetRef, prepared.decisionRef],
    adapterId: "p2p-local-materializer",
    adapterVersion: "1.0.0",
  });
}
