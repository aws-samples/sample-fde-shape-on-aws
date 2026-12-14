#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  canonicalizeJson,
  extractArtifactBundle,
  preparePortfolio,
  sha256Bytes,
  UUID_NAMESPACE_URL,
  uuidV5,
} from "../packages/core/dist/index.js";

const promotedAssetRef = "evaluation-pack.invoice-exception-v1@1.1.1";
const regressionCaseId = "SYN-RECEIPT-007";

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

function verifyCandidate(candidate) {
  if (
    candidate.schemaVersion !== "shape.promotion-candidate.v1" ||
    candidate.assetRef !== promotedAssetRef ||
    candidate.proposedVersion !== "1.1.1" ||
    candidate.reproduction !== "SYNTHETIC" ||
    candidate.status !== "PREPARED_FOR_REVIEW" ||
    !Array.isArray(candidate.files) ||
    candidate.files.length === 0
  ) {
    throw new Error("The promotion candidate is invalid.");
  }
  const { candidateId, ...body } = candidate;
  if (candidateId !== uuidV5(canonicalizeJson(body), UUID_NAMESPACE_URL)) {
    throw new Error(
      "The promotion candidate ID does not identify its canonical body.",
    );
  }
}

function candidateMatchesBundle(candidate, bundle) {
  const candidateFiles = new Map(
    candidate.files.map((entry) => [entry.path, entry.digest]),
  );
  if (candidateFiles.size !== bundle.files.length) return false;
  return bundle.files.every(
    (entry) => candidateFiles.get(entry.path) === entry.sha256,
  );
}

function constructedActual(regressionCase) {
  return {
    classification: regressionCase.expected.classification,
    disposition: regressionCase.expected.disposition,
    requiresEscalation: regressionCase.expected.requiresEscalation,
    recommendedAction: regressionCase.expected.recommendedAction,
    toolCalls: regressionCase.expectedTrajectory.requiredToolSequence,
  };
}

function defaultEvaluatorRunner({ python, entrypoint, inputPath }) {
  const result = spawnSync(python, [entrypoint, "--input", inputPath], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(
      `Deterministic evaluator failed: ${result.stderr || result.stdout}`,
    );
  }
  return { exitCode: result.status, output: JSON.parse(result.stdout) };
}

async function writeIdempotent(path, value) {
  const serialized = `${canonicalizeJson(value)}\n`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, serialized, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    if ((await readFile(path, "utf8")) !== serialized) {
      throw new Error(
        "The regression evidence already contains different data.",
      );
    }
  }
}

export async function runP2PPromotionRegression(options) {
  const workspace = resolve(options.workspace);
  const preparation = await readJson(
    join(workspace, "evidence/promotion-preparation.json"),
  );
  if (
    preparation.proposedAssetRef !== promotedAssetRef ||
    preparation.syntheticRegressionCaseId !== regressionCaseId ||
    preparation.customerFilesCopied !== false
  ) {
    throw new Error("The promotion preparation evidence is invalid.");
  }

  const portfolioPath = resolve(
    options.portfolio ??
      join(workspace, "synthetic-reproduction/portfolio.json"),
  );
  const [prepared] = await preparePortfolio(portfolioPath);
  if (prepared?.assetRef !== promotedAssetRef) {
    throw new Error(
      "The generated promotion artifact is not exact version 1.1.1.",
    );
  }
  const candidatePath = join(
    workspace,
    "customer-repository/.shape/promotion/evaluation-pack-v1-1/candidate.json",
  );
  const candidateBytes = await readFile(candidatePath);
  const candidate = JSON.parse(candidateBytes.toString("utf8"));
  verifyCandidate(candidate);
  if (
    candidate.candidateId !== preparation.candidateId ||
    !candidateMatchesBundle(candidate, prepared.bundle)
  ) {
    throw new Error(
      "The prepared artifact bytes do not match the reviewed promotion candidate.",
    );
  }

  const packRoot = join(
    workspace,
    "synthetic-reproduction/evaluation-pack-invoice-exception-v1",
  );
  const cases = (
    await readFile(
      join(packRoot, "cases/invoice-exception-cases.jsonl"),
      "utf8",
    )
  )
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const regressionCases = cases.filter(
    (entry) => entry.id === regressionCaseId,
  );
  if (regressionCases.length !== 1) {
    throw new Error(`Expected one ${regressionCaseId} regression case.`);
  }
  const regressionCase = regressionCases[0];
  const evaluatorInput = {
    schemaVersion: "shape.local-evaluator-input.v1",
    case: regressionCase,
    actual: constructedActual(regressionCase),
  };
  const inputPath = join(workspace, "evidence/promotion-regression-input.json");
  await writeIdempotent(inputPath, evaluatorInput);

  const runEvaluator = options.runEvaluator ?? defaultEvaluatorRunner;
  const extractedRoot = await mkdtemp(
    join(tmpdir(), "shape-promotion-artifact-"),
  );
  let checks;
  try {
    await extractArtifactBundle(prepared.bundle, extractedRoot);
    const evaluators = [
      {
        evaluator: "correctness",
        entrypoint: "src/evaluators/correctness.py",
      },
      {
        evaluator: "trajectory_tool_use",
        entrypoint: "src/evaluators/trajectory.py",
      },
    ];
    checks = evaluators.map(({ evaluator, entrypoint }) => {
      const execution = runEvaluator({
        python: options.python ?? "python3",
        entrypoint: join(extractedRoot, entrypoint),
        inputPath,
      });
      const result = execution.output;
      if (
        execution.exitCode !== 0 ||
        result.schemaVersion !== "shape.local-evaluator-result.v1" ||
        result.evaluator !== evaluator ||
        result.passed !== true ||
        result.label !== "PASS"
      ) {
        throw new Error(
          `Deterministic evaluator ${evaluator} did not satisfy its contract.`,
        );
      }
      return {
        evaluator,
        entrypoint,
        exitCode: 0,
        outputDigest: sha256Bytes(canonicalizeJson(result)),
        contractSatisfied: true,
      };
    });
  } finally {
    await rm(extractedRoot, { recursive: true, force: true });
  }
  const summary = {
    schemaVersion: "shape.p2p-promotion-executability.v1",
    assetRef: promotedAssetRef,
    candidateId: candidate.candidateId,
    candidateDigest: sha256Bytes(candidateBytes),
    artifactDigest: prepared.digest,
    caseId: regressionCaseId,
    caseDigest: sha256Bytes(canonicalizeJson(regressionCase)),
    inputDigest: sha256Bytes(canonicalizeJson(evaluatorInput)),
    execution: "DETERMINISTIC_ORACLE_SELF_TEST",
    observedModelOutput: false,
    modelQualityClaimed: false,
    checks,
    outcome: "PASS",
    customerFilesCopied: false,
    customerIdentifiersIncluded: false,
    rawCustomerEvidenceIncluded: false,
  };
  await writeIdempotent(
    join(workspace, "evidence/promotion-regression.json"),
    summary,
  );
  return summary;
}

async function main() {
  const result = await runP2PPromotionRegression({
    workspace: required(option("workspace"), "--workspace"),
    portfolio: option("portfolio"),
    python: option("python", "python3"),
  });
  process.stdout.write(
    `${JSON.stringify(
      {
        status: "REGRESSION_GATE_PASSED",
        assetRef: result.assetRef,
        regressionCaseId: result.caseId,
        evaluatorCount: result.checks.length,
        observedModelOutput: false,
        modelQualityClaimed: false,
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
