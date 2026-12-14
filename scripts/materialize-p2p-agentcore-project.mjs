#!/usr/bin/env node
import process from "node:process";
import {
  cp,
  mkdir,
  readFile,
  readdir,
  lstat,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse, stringify } from "yaml";
import { nativeNames } from "./lib/native-project.mjs";
import {
  canonicalizeJson,
  resolveInsideWithoutSymlinks,
} from "../packages/core/dist/index.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const overlayRoot = join(repositoryRoot, "reference/p2p/runtime-overlay");
export const DEFAULT_MODEL_ID = "us.moonshotai.kimi-k3";

function option(name, fallback) {
  const prefix = `--${name}=`;
  const value = process.argv.slice(2).find((entry) => entry.startsWith(prefix));
  return value?.slice(prefix.length) ?? fallback;
}

async function pathExists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
}

async function writePreDeploymentEvidence(path, value) {
  await mkdir(dirname(path), { recursive: true });
  if (await pathExists(path)) {
    const current = await readJson(path);
    if (
      current.schemaVersion !== "shape.m6-agentcore-materialization.v1" ||
      current.deploymentExecuted !== false ||
      canonicalizeJson(current) !== canonicalizeJson(value)
    ) {
      throw new Error(
        "Refusing to replace a different or non-SHAPE pre-deployment record.",
      );
    }
    return;
  }
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

async function copyTree(source, destination, allowOverwrite = false) {
  const details = await lstat(source);
  if (details.isSymbolicLink())
    throw new Error(
      "Native materialization does not follow source symbolic links.",
    );
  if (await pathExists(destination)) {
    const targetDetails = await lstat(destination);
    if (targetDetails.isSymbolicLink())
      throw new Error(
        "Native materialization does not follow destination symbolic links.",
      );
  }
  if (!details.isDirectory()) {
    await mkdir(dirname(destination), { recursive: true });
    if (await pathExists(destination)) {
      const [sourceBytes, destinationBytes] = await Promise.all([
        readFile(source),
        readFile(destination),
      ]);
      if (sourceBytes.equals(destinationBytes)) return;
      if (!allowOverwrite) {
        throw new Error(`Refusing to overwrite ${destination}.`);
      }
    }
    await cp(source, destination, {
      errorOnExist: !allowOverwrite,
      force: allowOverwrite,
    });
    return;
  }
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source)) {
    await copyTree(
      join(source, entry),
      join(destination, entry),
      allowOverwrite,
    );
  }
}

function schemaType(type, constant) {
  if (Array.isArray(type)) {
    return type.find((entry) => entry !== "null") ?? "string";
  }
  if (type !== undefined) return type;
  if (constant !== undefined) {
    if (constant === null) return "string";
    if (Number.isInteger(constant)) return "integer";
    if (typeof constant === "number") return "number";
    return typeof constant;
  }
  return "object";
}

function agentCoreSchema(source) {
  const type = schemaType(source.type, source.const);
  const result = { type };
  if (typeof source.description === "string") {
    result.description = source.description;
  }
  if (source.const !== undefined) {
    result.enum = [source.const];
  } else if (Array.isArray(source.enum)) {
    result.enum = source.enum;
  }
  if (type === "array" && source.items !== undefined) {
    result.items = agentCoreSchema(source.items);
  }
  if (type === "object" && source.properties !== undefined) {
    result.properties = Object.fromEntries(
      Object.entries(source.properties).map(([name, property]) => [
        name,
        agentCoreSchema(property),
      ]),
    );
  }
  if (Array.isArray(source.required) && source.required.length > 0) {
    result.required = source.required;
  }
  return result;
}

export async function materializeP2PAgentCoreProject({
  customerRepository,
  projectDirectory,
  modelId = DEFAULT_MODEL_ID,
  ...nameOptions
}) {
  const names = nativeNames(nameOptions);
  if (typeof modelId !== "string" || modelId.trim().length === 0) {
    throw new Error(
      "A non-empty Bedrock model or inference profile ID is required.",
    );
  }
  const customerRoot = resolve(customerRepository);
  const projectRoot = await resolveInsideWithoutSymlinks(
    customerRoot,
    projectDirectory,
    { allowMissing: true },
  );
  const projectConfig = join(projectRoot, "agentcore/agentcore.json");
  const requiredCustomerPaths = [
    "skills/invoice-exception-triage/SKILL.md",
    "integrations/sap-odata-p2p/server.ts",
    "integrations/sap-odata-p2p/fixtures/synthetic-sap-p2p.json",
    "integrations/sap-odata-p2p/registry/tools.json",
    "evaluations/p2p/cases/invoice-exception-cases.jsonl",
    "evaluations/p2p/src/evaluators/correctness.py",
    "evaluations/p2p/src/evaluators/trajectory.py",
  ];
  for (const relativePath of requiredCustomerPaths) {
    if (!(await pathExists(join(customerRoot, relativePath)))) {
      throw new Error(
        `The activated customer repository is missing ${relativePath}.`,
      );
    }
    await resolveInsideWithoutSymlinks(customerRoot, relativePath);
  }
  if (!(await pathExists(projectRoot))) {
    throw new Error(
      `Create an empty version-2 project with the pinned CLI: agentcore create --name ${names.projectName} --template empty --skip-git --skip-install --json`,
    );
  }
  let previousConfig;
  let refreshable = false;
  if (await pathExists(projectConfig)) {
    const current = await readJson(
      await resolveInsideWithoutSymlinks(
        projectRoot,
        "agentcore/agentcore.json",
      ),
    );
    previousConfig = current;
    if (current.version !== 2)
      throw new Error(
        "Materialization requires a fresh version-2 scaffold or official v0 migration; do not manually change its version field.",
      );
    const untouched =
      current.name === names.projectName &&
      (current.runtimes?.length ?? 0) === 0 &&
      (current.agentCoreGateways?.length ?? 0) === 0 &&
      (current.harnesses?.length ?? 0) === 0 &&
      !Object.values(current).some(
        (value) => Array.isArray(value) && value.length > 0,
      );
    refreshable =
      current.name === names.projectName &&
      current.tags?.["agentcore:created-by"] === "project-shape" &&
      current.runtimes?.length === 0 &&
      current.harnesses?.length === 1 &&
      current.harnesses[0]?.name === names.harnessName &&
      current.policyEngines?.length === 0 &&
      !(await pathExists(
        join(projectRoot, "agentcore/.cli/deployed-state.json"),
      ));
    if (!untouched && !refreshable) {
      throw new Error(
        "The destination is neither an untouched scaffold nor a pre-deployment SHAPE project.",
      );
    }
  } else
    throw new Error(
      "The destination lacks the native CLI-generated project configuration.",
    );

  const harnessDirectory = join(projectRoot, "app", names.harnessName);
  const toolCatalog = await readJson(
    join(customerRoot, "integrations/sap-odata-p2p/registry/tools.json"),
  );
  const writeTool = toolCatalog.tools.find(
    (tool) => tool.name === "odata_execute_approved_action",
  );
  if (!writeTool || writeTool.inputSchema.properties.approval)
    throw new Error(
      "Activate the current human-confirmed P2P MCP contract before materialization.",
    );
  const harness = {
    name: names.harnessName,
    model: { bedrockModelConfig: { modelId: modelId.trim() } },
    tools: [
      {
        type: "inline_function",
        name: "request_invoice_note",
        config: {
          inlineFunction: {
            description:
              "Hand the exact invoice and note to the trusted customer-side client for fresh human MCP form approval and execution. This request does not execute or approve a write. Missing or declining clients deny it.",
            inputSchema: writeTool.inputSchema,
          },
        },
      },
    ],
    // Deployable skills are bound to a verified customer-owned S3 prefix in a separate step.
    skills: [],
    allowedTools: [
      "skills",
      "read",
      "shell",
      "todo_write",
      "retrieve_context",
      "@sap-p2p-tools",
      "@request_invoice_note",
    ],
    memory: { disabled: {} },
    maxIterations: 20,
    timeoutSeconds: 300,
    tags: { "agentcore:created-by": "project-shape" },
  };
  // Omitted authorizerConfiguration selects the native AWS IAM default.
  const harnessPath = await resolveInsideWithoutSymlinks(
    projectRoot,
    `app/${names.harnessName}/harness.yaml`,
    { allowMissing: true },
  );
  if (await pathExists(harnessPath)) {
    const current = parse(await readFile(harnessPath, "utf8"));
    if (canonicalizeJson(current) !== canonicalizeJson(harness))
      throw new Error(
        "The existing Harness differs; preserve it and review changes rather than rematerializing over it.",
      );
  }

  const toolDefinitions = toolCatalog.tools
    .filter((tool) => tool.name !== "odata_execute_approved_action")
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: agentCoreSchema(tool.inputSchema),
    }));
  const config = {
    name: names.projectName,
    version: 2,
    managedBy: "CDK",
    tags: {
      "agentcore:created-by": "project-shape",
      "agentcore:project-name": names.projectName,
    },
    runtimes: [],
    memories: [],
    knowledgeBases: [],
    credentials: [],
    evaluators: [
      {
        name: names.evaluatorName,
        level: "SESSION",
        description:
          "Deterministically checks P2P tool trajectory and controlled-write safety.",
        config: {
          codeBased: {
            managed: {
              codeLocation: "evaluations/p2p/agentcore",
              entrypoint: "evaluator.handler",
              timeoutSeconds: 60,
            },
          },
        },
      },
    ],
    onlineEvalConfigs: [],
    agentCoreGateways: [
      {
        name: names.gatewayName,
        protocolType: "MCP",
        description:
          "Synthetic SAP-shaped P2P tools selected through Project SHAPE.",
        targets: [
          {
            name: names.targetName,
            targetType: "lambda",
            toolDefinitions,
            compute: {
              host: "Lambda",
              implementation: {
                language: "Python",
                path: "integrations/sap-odata-p2p",
                handler: "lambda_handler.handler",
              },
              pythonVersion: "PYTHON_3_13",
              timeout: 30,
              memorySize: 512,
            },
          },
        ],
        authorizerType: "AWS_IAM",
        enableSemanticSearch: true,
        exceptionLevel: "NONE",
      },
    ],
    policyEngines: [],
    configBundles: [],
    harnesses: [
      {
        name: names.harnessName,
        path: `app/${names.harnessName}`,
      },
    ],
    payments: [],
  };
  if (
    refreshable &&
    canonicalizeJson(previousConfig) !== canonicalizeJson(config)
  )
    throw new Error(
      "The existing SHAPE project configuration was customized; preserve it and review changes rather than rematerializing over it.",
    );
  const copies = [
    ["skills/invoice-exception-triage", "skills/invoice-exception-triage"],
    ["integrations/sap-odata-p2p", "integrations/sap-odata-p2p"],
    ["evaluations/p2p", "evaluations/p2p"],
  ];
  for (const [source, destination] of copies) {
    await resolveInsideWithoutSymlinks(customerRoot, source);
    await resolveInsideWithoutSymlinks(projectRoot, destination, {
      allowMissing: true,
    });
    await copyTree(join(customerRoot, source), join(projectRoot, destination));
  }
  for (const entry of await readdir(overlayRoot)) {
    if (["README.md", "app"].includes(entry)) continue;
    await resolveInsideWithoutSymlinks(projectRoot, entry, {
      allowMissing: true,
    });
    await copyTree(join(overlayRoot, entry), join(projectRoot, entry));
  }
  await resolveInsideWithoutSymlinks(projectRoot, `app/${names.harnessName}`, {
    allowMissing: true,
  });
  await mkdir(harnessDirectory, { recursive: true });
  await copyTree(
    join(overlayRoot, "app/ShapeP2PHarness/system-prompt.md"),
    join(harnessDirectory, "system-prompt.md"),
  );
  if (!(await pathExists(harnessPath)))
    await writeFile(harnessPath, stringify(harness), { flag: "wx" });
  await writeFile(projectConfig, `${JSON.stringify(config, null, 2)}\n`);

  const evidence = {
    schemaVersion: "shape.m6-agentcore-materialization.v1",
    ...names,
    cliVersion: "1.0.3",
    projectFormatVersion: 2,
    projectDirectory,
    modelId: modelId.trim(),
    memoryMode: "disabled",
    gatewayTarget: names.targetName,
    gatewayTargetLanguage: "Python",
    deploymentPhase: "BOOTSTRAP",
    policyMode: "PENDING_EXACT_GATEWAY_BINDING",
    customEvaluator: names.evaluatorName,
    copiedAssetKinds: ["SKILL", "MCP_SERVER", "EVALUATION_PACK"],
    deploymentExecuted: false,
    rawCustomerEvidencePublished: false,
  };
  await writePreDeploymentEvidence(
    await resolveInsideWithoutSymlinks(
      dirname(customerRoot),
      "evidence/agentcore-materialization.json",
      { allowMissing: true },
    ),
    evidence,
  );
  return { projectRoot, config, evidence };
}

async function main() {
  const customerRepository = option(
    "customer-repository",
    ".shape/work/m6/customer-repository",
  );
  const projectDirectory = option(
    "project-directory",
    "delivery/p2p-agentcore",
  );
  const result = await materializeP2PAgentCoreProject({
    customerRepository,
    projectDirectory,
    modelId: option("model-id", DEFAULT_MODEL_ID),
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
        status: "MATERIALIZED",
        projectRoot: result.projectRoot,
        modelId: result.evidence.modelId,
        nextCommand: `cd ${result.projectRoot} && agentcore build --json`,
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
