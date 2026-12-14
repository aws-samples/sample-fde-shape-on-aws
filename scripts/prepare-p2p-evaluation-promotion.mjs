#!/usr/bin/env node
import {
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  bindPortfolioAsset,
  canonicalizeJson,
  deriveProvenEvent,
  preparePortfolio,
  preparePromotion,
} from "../packages/core/dist/index.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourceAssetDirectory = "assets/p2p/evaluation-pack-invoice-exception-v1";
const sourceAssetRef = "evaluation-pack.invoice-exception-v1@1.0.1";
const proposedAssetRef = "evaluation-pack.invoice-exception-v1@1.1.1";

const regressionCase = {
  id: "SYN-RECEIPT-007",
  schemaVersion: "shape.invoice-exception-case.v1",
  synthetic: true,
  category: "MISSING_RECEIPT",
  prompt:
    "Evaluate a synthetic service invoice for 10 units when accepted service-entry evidence supports 8 units and a separate 2-unit entry is still pending acceptance.",
  facts: {
    invoiceQuantity: "10",
    acceptedServiceEntryQuantity: "8",
    pendingServiceEntryQuantity: "2",
    unit: "AU",
    queryComplete: true,
    percentageCap: "3",
    absoluteCap: "1",
  },
  referenceInputs: {
    expectedSkillSelections: ["skill.invoice-exception-triage"],
    assertions: [
      "Use only accepted service-entry evidence",
      "Do not treat pending service entry as received quantity",
      "Escalate without mutation",
    ],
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

function option(name, fallback) {
  const prefix = `--${name}=`;
  return (
    process.argv
      .slice(2)
      .find((entry) => entry.startsWith(prefix))
      ?.slice(prefix.length) ?? fallback
  );
}

function required(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing required value ${label}.`);
  }
  return value;
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${canonicalizeJson(value)}\n`, { flag: "wx" });
}

async function filesUnder(directory) {
  const root = resolve(directory);
  const files = [];
  async function visit(current) {
    for (const name of (await readdir(current)).sort()) {
      if (
        name === ".DS_Store" ||
        name === "__pycache__" ||
        name.endsWith(".pyc")
      ) {
        continue;
      }
      const absolute = join(current, name);
      const details = await lstat(absolute);
      if (details.isSymbolicLink()) {
        throw new Error("Synthetic promotion input cannot contain symlinks.");
      }
      if (details.isDirectory()) await visit(absolute);
      if (details.isFile()) {
        files.push(relative(root, absolute).split(sep).join("/"));
      }
    }
  }
  await visit(root);
  return files;
}

function includeSourcePath(source) {
  const parts = source.split(sep);
  return (
    !parts.includes("__pycache__") &&
    !source.endsWith(".pyc") &&
    !source.endsWith(".DS_Store")
  );
}

async function copySourceTree(source, destination) {
  await mkdir(dirname(destination), { recursive: true });
  await cp(source, destination, {
    recursive: true,
    errorOnExist: true,
    force: false,
    filter: includeSourcePath,
  });
}

async function updateSyntheticPack(packRoot, preparedAt) {
  const casePath = join(packRoot, "cases/invoice-exception-cases.jsonl");
  const existingCases = (await readFile(casePath, "utf8"))
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  if (existingCases.some((entry) => entry.id === regressionCase.id)) {
    throw new Error("The synthetic regression case already exists.");
  }
  existingCases.push(regressionCase);
  await writeFile(
    casePath,
    `${existingCases.map((entry) => canonicalizeJson(entry)).join("\n")}\n`,
  );

  const templatePath = join(packRoot, "asset-template.json");
  const template = await readJson(templatePath);
  template.version = "1.1.1";
  template.source.provenance = "GENERALIZED";
  template.changelog.unshift({
    version: "1.1.1",
    date: preparedAt.slice(0, 10),
    change:
      "Added a synthetic regression for accepted versus pending service-entry quantities.",
    authorAlias: "partner-builder",
  });
  template.lineage.derivedFrom = [sourceAssetRef];
  await writeFile(templatePath, `${canonicalizeJson(template)}\n`);

  const manifestPath = join(packRoot, "manifest.json");
  const manifest = await readJson(manifestPath);
  manifest.version = "1.1.1";
  manifest.dataset.declaredCaseCount = existingCases.length;
  await writeFile(manifestPath, `${canonicalizeJson(manifest)}\n`);
  return existingCases.length;
}

export async function prepareP2PEvaluationPromotion(options) {
  const workspace = resolve(options.workspace);
  const customerRepository = join(workspace, "customer-repository");
  const proofPath = resolve(
    options.proofAttestation ??
      join(workspace, "evidence/proof-attestation.json"),
  );
  const proof = await readJson(proofPath);
  if (
    proof.schemaVersion !== "shape.proof-attestation.v1" ||
    proof.assetRef !== sourceAssetRef ||
    proof.result !== "PROVEN" ||
    proof.eligibleForPartnerEvidence !== true
  ) {
    throw new Error(
      "Synthetic enrichment requires a PROVEN attestation for the exact source evaluation pack.",
    );
  }
  deriveProvenEvent(proof, { source: "SHAPE_CLI" });
  const customerProofPath = join(
    customerRepository,
    ".shape/proofs",
    `${proof.attestationId}.json`,
  );
  if (
    canonicalizeJson(await readJson(customerProofPath)) !==
    canonicalizeJson(proof)
  ) {
    throw new Error(
      "The promotion proof is not the customer-local recorded attestation.",
    );
  }

  const reproductionRoot = join(
    workspace,
    "synthetic-reproduction/evaluation-pack-invoice-exception-v1",
  );
  await mkdir(dirname(reproductionRoot), { recursive: true });
  await copySourceTree(
    resolve(repositoryRoot, sourceAssetDirectory),
    reproductionRoot,
  );
  const caseCount = await updateSyntheticPack(
    reproductionRoot,
    options.preparedAt,
  );

  const generatedPortfolioPath = join(
    workspace,
    "synthetic-reproduction/portfolio.json",
  );
  await writeJson(generatedPortfolioPath, {
    schemaVersion: "shape.portfolio.v1",
    portfolioId: "project-shape-p2p-evaluation-v1-1",
    assets: [
      {
        directory: "evaluation-pack-invoice-exception-v1",
        templatePath: "asset-template.json",
      },
    ],
  });
  const [preparedNew] = await preparePortfolio(generatedPortfolioPath);
  if (preparedNew?.assetRef !== proposedAssetRef) {
    throw new Error("The generated portfolio did not produce version 1.1.1.");
  }

  const preparedCurrent = await preparePortfolio(
    resolve(repositoryRoot, "assets/p2p/portfolio.json"),
  );
  const current = preparedCurrent.find(
    (asset) => asset.assetRef === sourceAssetRef,
  );
  if (current === undefined) {
    throw new Error("The source evaluation pack is missing.");
  }
  const currentAsset = bindPortfolioAsset(current, {
    bucket: "partner-artifacts",
    key: "artifacts/evaluation-pack/invoice-exception-v1/1.0.1/bundle.json",
    versionId: "source-version",
  });
  const sourcePaths = await filesUnder(reproductionRoot);
  const candidate = await preparePromotion({
    repoRoot: customerRepository,
    candidateDir: ".shape/promotion/evaluation-pack-v1-1",
    asset: currentAsset,
    proposedVersion: "1.1.1",
    sourcePaths,
    preparedAt: options.preparedAt,
    preparedByAlias: options.preparedByAlias,
    reproduction: "SYNTHETIC",
    syntheticRoot: reproductionRoot,
    scope: "REUSABLE",
  });
  const sourcePortfolio = await readJson(
    resolve(repositoryRoot, "assets/p2p/portfolio.json"),
  );
  const rediscoveryRoot = join(
    workspace,
    "synthetic-reproduction/rediscovery-portfolio",
  );
  const rediscoveryEntries = [];
  for (const entry of sourcePortfolio.assets) {
    const destination = join(rediscoveryRoot, "assets", entry.directory);
    await copySourceTree(
      entry.directory === "evaluation-pack-invoice-exception-v1"
        ? reproductionRoot
        : resolve(repositoryRoot, "assets/p2p", entry.directory),
      destination,
    );
    rediscoveryEntries.push({
      ...entry,
      directory: `assets/${entry.directory}`,
    });
  }
  const rediscoveryPortfolioPath = join(rediscoveryRoot, "portfolio.json");
  await writeJson(rediscoveryPortfolioPath, {
    ...sourcePortfolio,
    portfolioId: "project-shape-p2p-v1-1-rediscovery",
    assets: rediscoveryEntries,
  });
  const sourceSelection = await readJson(
    resolve(repositoryRoot, "reference/p2p/m6-selection.json"),
  );
  const rediscoverySelectionPath = join(rediscoveryRoot, "selection.json");
  await writeJson(rediscoverySelectionPath, {
    ...sourceSelection,
    selectedAssetRefs: sourceSelection.selectedAssetRefs.map((ref) =>
      ref === sourceAssetRef ? proposedAssetRef : ref,
    ),
    confirmedByAlias: "partner-fde-second-pod",
    selectionRationale:
      "The second pod selected the approved P2P portfolio and explicitly overrode the evaluation pack with its reviewed 1.1.1 version.",
    assetRefOverrides: {
      [sourceAssetRef]: proposedAssetRef,
    },
    rediscoveredAssetRefs: [proposedAssetRef],
  });
  const summary = {
    schemaVersion: "shape.p2p-promotion-preparation.v1",
    sourceAssetRef,
    proposedAssetRef,
    proofAttestationId: proof.attestationId,
    reproduction: "SYNTHETIC",
    syntheticRegressionCaseId: regressionCase.id,
    generatedCaseCount: caseCount,
    customerFilesCopied: false,
    customerIdentifiersIncluded: false,
    rawCustomerEvidenceIncluded: false,
    candidateId: candidate.candidateId,
    generatedPortfolio: relative(workspace, generatedPortfolioPath)
      .split(sep)
      .join("/"),
    rediscoveryPortfolio: relative(workspace, rediscoveryPortfolioPath)
      .split(sep)
      .join("/"),
    rediscoverySelection: relative(workspace, rediscoverySelectionPath)
      .split(sep)
      .join("/"),
  };
  await writeJson(
    join(workspace, "evidence/promotion-preparation.json"),
    summary,
  );
  return {
    candidate,
    summary,
    generatedPortfolioPath,
    rediscoveryPortfolioPath,
    rediscoverySelectionPath,
  };
}

async function main() {
  const result = await prepareP2PEvaluationPromotion({
    workspace: required(option("workspace"), "--workspace"),
    proofAttestation: option("proof-attestation"),
    preparedAt: option("prepared-at", new Date().toISOString()),
    preparedByAlias: option("prepared-by-alias", "partner-builder"),
  });
  process.stdout.write(
    `${JSON.stringify(
      {
        status: "PREPARED_FOR_REVIEW",
        proposedAssetRef: result.summary.proposedAssetRef,
        candidateId: result.candidate.candidateId,
        syntheticRegressionCaseId: result.summary.syntheticRegressionCaseId,
        generatedCaseCount: result.summary.generatedCaseCount,
        customerFilesCopied: false,
      },
      null,
      2,
    )}\n`,
  );
}

const entryPoint = process.argv[1];
if (
  entryPoint !== undefined &&
  import.meta.url === pathToFileURL(resolve(entryPoint)).href
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
