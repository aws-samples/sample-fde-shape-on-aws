#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFile, stat, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  canonicalizeJson,
  digestTargetPaths,
  resolveInsideWithoutSymlinks,
  sha256Bytes,
} from "../packages/core/dist/index.js";
import { nativeNames, readNativeHarness } from "./lib/native-project.mjs";
import { readNativeDeployment } from "./lib/native-deployment.mjs";

const BOUND_ASSET_IDS = [
  "skill.invoice-exception-triage",
  "mcp.sap-odata-p2p",
  "evaluation-pack.invoice-exception-v1",
];

const ADAPTER_FILES = [
  "app/ShapeP2PHarness/system-prompt.md",
  "evaluations/p2p/agentcore/evaluator.py",
  "evaluations/p2p/agentcore/requirements.txt",
  "evaluations/p2p/agentcore/pyproject.toml",
  "evaluations/p2p/agentcore/uv.lock",
  "integrations/sap-odata-p2p/lambda_handler.py",
  "integrations/sap-odata-p2p/pyproject.toml",
  "integrations/sap-odata-p2p/uv.lock",
  "policies/p2p/approved-write.cedar",
  "policies/p2p/read-tools.cedar",
];

function option(name) {
  const prefix = `--${name}=`;
  return process.argv
    .slice(2)
    .find((entry) => entry.startsWith(prefix))
    ?.slice(prefix.length);
}

function required(value, label) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Missing required value ${label}.`);
  }
  return value;
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function existingFile(path, label) {
  const metadata = await stat(path).catch(() => undefined);
  if (metadata?.isFile() !== true) {
    throw new Error(`${label} is missing.`);
  }
}

async function identicalFile(source, destination, label) {
  const [sourceBytes, destinationBytes] = await Promise.all([
    readFile(source),
    readFile(destination),
  ]);
  if (!sourceBytes.equals(destinationBytes)) {
    throw new Error(`${label} differs from the activated customer source.`);
  }
  return sha256Bytes(sourceBytes);
}

function pythonAstDigest(path, label) {
  const result = spawnSync(
    "python3",
    [
      "-c",
      [
        "import ast, hashlib, pathlib, sys",
        "source = pathlib.Path(sys.argv[1]).read_text(encoding='utf-8')",
        "tree = ast.dump(ast.parse(source), include_attributes=False)",
        "print(hashlib.sha256(tree.encode('utf-8')).hexdigest())",
      ].join("; "),
      path,
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0 || result.stdout.trim() === "") {
    throw new Error(`${label} could not be parsed as Python.`);
  }
  return `sha256:${result.stdout.trim()}`;
}

async function equivalentAdapterFile(source, destination, label) {
  const [sourceBytes, destinationBytes] = await Promise.all([
    readFile(source),
    readFile(destination),
  ]);
  if (sourceBytes.equals(destinationBytes)) {
    return {
      digest: sha256Bytes(sourceBytes),
      verification: "BYTE_IDENTICAL",
    };
  }
  if (source.endsWith(".py")) {
    const sourceAst = pythonAstDigest(source, label);
    const destinationAst = pythonAstDigest(destination, label);
    if (sourceAst === destinationAst) {
      return {
        digest: sourceAst,
        verification: "PYTHON_AST_EQUIVALENT",
      };
    }
  }
  throw new Error(`${label} differs from the reference runtime adapter.`);
}

async function writeIdempotent(path, value) {
  const serialized = `${canonicalizeJson(value)}\n`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, serialized, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    if ((await readFile(path, "utf8")) !== serialized) {
      throw new Error(`${path} already contains different evidence.`);
    }
  }
}

export async function verifyP2PRuntimeBinding({
  customerRepository,
  projectRoot,
  materializationSummary,
  skillStageSummary,
  policyBindingSummary,
  runtimeOverlay,
  output,
  selectedAssetRefs,
  planId,
  ...nameOptions
}) {
  const customerRoot = resolve(
    required(customerRepository, "customerRepository"),
  );
  const deployedProject = resolve(required(projectRoot, "projectRoot"));
  const overlayRoot = resolve(required(runtimeOverlay, "runtimeOverlay"));
  const manifestPath = await resolveInsideWithoutSymlinks(
    customerRoot,
    ".shape/activation-manifest.json",
  );
  const deployedStatePath = await resolveInsideWithoutSymlinks(
    deployedProject,
    "agentcore/.cli/deployed-state.json",
  );
  await Promise.all([
    existingFile(manifestPath, "Activation manifest"),
    existingFile(deployedStatePath, "AgentCore deployed state"),
  ]);

  const [manifestBytes, manifest, materialization, skillStage, policyBinding] =
    await Promise.all([
      readFile(manifestPath),
      readJson(manifestPath),
      readJson(
        resolve(required(materializationSummary, "materializationSummary")),
      ),
      readJson(resolve(required(skillStageSummary, "skillStageSummary"))),
      readJson(resolve(required(policyBindingSummary, "policyBindingSummary"))),
    ]);
  if (manifest.schemaVersion !== "shape.activation-manifest.v1") {
    throw new Error("Unsupported activation manifest.");
  }
  const names = nativeNames({ ...materialization, ...nameOptions });

  const boundAssets = [];
  const selected =
    selectedAssetRefs ??
    BOUND_ASSET_IDS.map((id) => {
      const matches = manifest.entries.filter(
        (entry) =>
          entry.assetRef.split("@")[0] === id &&
          (!planId || entry.planId === planId),
      );
      if (matches.length !== 1)
        throw new Error(
          `Select one exact activated version for ${id}; ambiguous manifest selections are not permitted.`,
        );
      return matches[0].assetRef;
    });
  if (
    !BOUND_ASSET_IDS.every(
      (id) => selected.filter((ref) => ref.split("@")[0] === id).length === 1,
    )
  )
    throw new Error(
      "Selected runtime assets must identify each required component exactly once.",
    );
  for (const assetRef of selected) {
    const entry = manifest.entries?.find(
      (candidate) =>
        candidate.assetRef === assetRef &&
        (!planId || candidate.planId === planId),
    );
    if (
      entry === undefined ||
      entry.state !== "UNCHANGED" ||
      entry.digestVerification?.status !== "VERIFIED" ||
      !Array.isArray(entry.targetPaths) ||
      entry.targetPaths.length === 0
    ) {
      throw new Error(`${assetRef} is not activated, verified, and unchanged.`);
    }
    if (
      (await digestTargetPaths(customerRoot, entry.targetPaths)) !==
      entry.currentDigest
    )
      throw new Error(
        `${assetRef} no longer matches the exact activated manifest digest.`,
      );
    const fileDigests = [];
    for (const relativePath of [...entry.targetPaths].sort()) {
      fileDigests.push(
        await identicalFile(
          await resolveInsideWithoutSymlinks(customerRoot, relativePath),
          await resolveInsideWithoutSymlinks(deployedProject, relativePath),
          `${assetRef}:${relativePath}`,
        ),
      );
    }
    boundAssets.push({
      assetRef,
      fileCount: entry.targetPaths.length,
      activatedDigest: entry.currentDigest,
      deployedFileSetDigest: sha256Bytes(fileDigests.sort().join("\n")),
      byteIdentical: true,
    });
  }

  const skill = boundAssets.find(
    (entry) =>
      entry.assetRef.split("@")[0] === "skill.invoice-exception-triage",
  );
  if (
    skillStage.schemaVersion !== "shape.m6-harness-skill-stage.v1" ||
    skillStage.assetRef !== skill?.assetRef ||
    skillStage.activationDigest !== skill.activatedDigest ||
    skillStage.allObjectsVersioned !== true ||
    skillStage.customerOwnedStore !== true ||
    skillStage.rawCustomerEvidencePublished !== false
  ) {
    throw new Error(
      "The deployed Harness skill stage is not linked to the activated exact skill.",
    );
  }

  if (
    materialization.schemaVersion !== "shape.m6-agentcore-materialization.v1" ||
    materialization.rawCustomerEvidencePublished !== false ||
    !["SKILL", "MCP_SERVER", "EVALUATION_PACK"].every((kind) =>
      materialization.copiedAssetKinds?.includes(kind),
    )
  ) {
    throw new Error(
      "The deployed project lacks a valid customer-local materialization record.",
    );
  }
  if (
    policyBinding.schemaVersion !== "shape.m6-agentcore-policy-binding.v1" ||
    policyBinding.gatewayBound !== true ||
    policyBinding.policyMode !== "ENFORCE" ||
    policyBinding.defaultDenyCoversNonMatchingWrites !== true ||
    policyBinding.harnessGatewayToolPresent !== true ||
    policyBinding.rawCustomerEvidencePublished !== false
  ) {
    throw new Error(
      "The deployed project lacks a valid AgentCore policy binding record.",
    );
  }

  const adapterFiles = [];
  for (const relativePath of ADAPTER_FILES) {
    const verification = await equivalentAdapterFile(
      join(overlayRoot, relativePath),
      join(
        deployedProject,
        relativePath.replace(
          "app/ShapeP2PHarness/",
          `app/${names.harnessName}/`,
        ),
      ),
      `runtime-adapter:${relativePath}`,
    );
    adapterFiles.push({ path: relativePath, ...verification });
  }

  const [projectConfig, harnessConfig, deployment] = await Promise.all([
    readJson(join(deployedProject, "agentcore/agentcore.json")),
    readNativeHarness(deployedProject, names.harnessName).then(
      (value) => value.harness,
    ),
    readNativeDeployment({ ...nameOptions, projectRoot: deployedProject }),
  ]);
  const resources = deployment.resources;
  if (
    projectConfig.version !== 2 ||
    projectConfig.name !== names.projectName ||
    projectConfig.harnesses?.some(
      (entry) => entry.name === names.harnessName,
    ) !== true ||
    projectConfig.agentCoreGateways?.some(
      (entry) =>
        entry.name === names.gatewayName && entry.authorizerType === "AWS_IAM",
    ) !== true ||
    projectConfig.evaluators?.some(
      (entry) => entry.name === names.evaluatorName,
    ) !== true ||
    projectConfig.policyEngines?.some(
      (entry) => entry.name === names.policyName,
    ) !== true ||
    harnessConfig.name !== names.harnessName ||
    harnessConfig.authorizerConfiguration !== undefined ||
    !Array.isArray(harnessConfig.skills) ||
    harnessConfig.skills.length === 0 ||
    !Array.isArray(harnessConfig.tools) ||
    harnessConfig.tools.length === 0 ||
    !harnessConfig.tools.some(
      (tool) =>
        tool.type === "agentcore_gateway" &&
        tool.config?.agentCoreGateway?.gatewayArn ===
          resources?.mcp?.gateways?.[names.gatewayName]?.gatewayArn &&
        tool.config?.agentCoreGateway?.outboundAuth?.awsIam !== undefined,
    ) ||
    resources?.harnesses?.[names.harnessName] === undefined ||
    resources?.mcp?.gateways?.[names.gatewayName] === undefined ||
    resources?.evaluators?.[names.evaluatorName] === undefined ||
    (!resources?.policyEngines?.[names.policyName]?.policyEngineArn &&
      !Object.keys(resources?.policies ?? {}).some((name) =>
        name.startsWith(`${names.policyName}/`),
      ))
  ) {
    throw new Error(
      "The deployed AgentCore state does not contain the expected assembled resources.",
    );
  }

  const result = {
    schemaVersion: "shape.p2p-runtime-binding-summary.v1",
    status: "PASS",
    activationManifestDigest: sha256Bytes(manifestBytes),
    exactActivatedAssetsBound: true,
    boundAssets,
    runtimeAdapter: {
      source: "REFERENCE_P2P_RUNTIME_OVERLAY",
      fileCount: ADAPTER_FILES.length,
      deployedFileSetDigest: sha256Bytes(
        adapterFiles
          .map(({ path, digest, verification }) =>
            [path, digest, verification].join(":"),
          )
          .sort()
          .join("\n"),
      ),
      sourceEquivalent: true,
      verificationModes: [
        ...new Set(adapterFiles.map(({ verification }) => verification)),
      ].sort(),
    },
    managedHarnessConfigured: true,
    gatewayConfigured: true,
    customEvaluatorConfigured: true,
    policyEnforcementConfigured: true,
    customerOwnedSkillStore: true,
    rawCustomerEvidenceIncluded: false,
    customerIdentifiersIncluded: false,
  };
  await writeIdempotent(resolve(required(output, "output")), result);
  return result;
}

async function main() {
  const result = await verifyP2PRuntimeBinding({
    customerRepository: option("customer-repository"),
    projectRoot: option("project-root"),
    materializationSummary: option("materialization-summary"),
    skillStageSummary: option("skill-stage-summary"),
    policyBindingSummary: option("policy-binding-summary"),
    runtimeOverlay:
      option("runtime-overlay") ?? "reference/p2p/runtime-overlay",
    output: option("output"),
    profile: option("profile"),
    region: option("region"),
    projectName: option("project-name"),
    harnessName: option("harness-name"),
    gatewayName: option("gateway-name"),
    evaluatorName: option("evaluator-name"),
    policyName: option("policy-name"),
    targetName: option("target-name"),
  });
  process.stdout.write(
    `${JSON.stringify(
      {
        status: "RUNTIME_BINDING_VERIFIED",
        exactActivatedAssetCount: result.boundAssets.length,
        runtimeAdapterFileCount: result.runtimeAdapter.fileCount,
        managedHarnessConfigured: result.managedHarnessConfigured,
        customerIdentifiersIncluded: result.customerIdentifiersIncluded,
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
