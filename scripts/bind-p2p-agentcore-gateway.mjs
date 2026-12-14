#!/usr/bin/env node
import process from "node:process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  nativeNames,
  nativePolicyNames,
  readNativeHarness,
  writeNativeHarness,
} from "./lib/native-project.mjs";

const GATEWAY_ARN_PATTERN =
  /^arn:(?:aws|aws-us-gov|aws-cn):bedrock-agentcore:[a-z0-9-]+:\d{12}:gateway\/[A-Za-z0-9_-]+$/;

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

function exactGatewayStatement(statement, gatewayArn, targetName) {
  const marker = "resource is AgentCore::Gateway";
  if (!statement.includes(marker)) {
    throw new Error(
      "The policy template is not scoped to the AgentCore Gateway type.",
    );
  }
  const actions = [...statement.matchAll(/AgentCore::Action::"([^"]+)"/g)];
  if (
    actions.length === 0 ||
    actions.some(([, action]) => !/^SapP2PTools___[a-z_]+$/.test(action))
  ) {
    throw new Error("The policy template contains an unexpected tool target.");
  }
  return statement
    .replace(marker, `resource == AgentCore::Gateway::"${gatewayArn}"`)
    .replaceAll(
      'AgentCore::Action::"SapP2PTools___',
      `AgentCore::Action::"${targetName}___`,
    );
}

export async function bindP2PAgentCoreGateway({
  projectRoot,
  gatewayArn,
  evidencePath,
  ...nameOptions
}) {
  const names = nativeNames(nameOptions);
  const policyNames = nativePolicyNames(nameOptions);
  if (!GATEWAY_ARN_PATTERN.test(gatewayArn)) {
    throw new Error("A valid deployed AgentCore Gateway ARN is required.");
  }
  const root = resolve(projectRoot);
  const configPath = join(root, "agentcore/agentcore.json");
  const {
    config,
    harness,
    path: harnessPath,
  } = await readNativeHarness(root, names.harnessName);
  if (
    config.name !== names.projectName ||
    config.tags?.["agentcore:created-by"] !== "project-shape"
  ) {
    throw new Error("Refusing to bind a project not owned by Project SHAPE.");
  }
  const gateway = config.agentCoreGateways?.find(
    (candidate) => candidate.name === names.gatewayName,
  );
  const unbound =
    gateway?.policyEngineConfiguration === undefined &&
    config.policyEngines?.length === 0;
  const refreshableBinding =
    gateway?.policyEngineConfiguration?.policyEngineName === names.policyName &&
    gateway.policyEngineConfiguration.mode === "ENFORCE" &&
    config.policyEngines?.length === 1 &&
    config.policyEngines[0]?.name === names.policyName &&
    JSON.stringify(config.policyEngines[0]).includes(gatewayArn);
  if (gateway === undefined || (!unbound && !refreshableBinding)) {
    throw new Error(
      "The project is neither an unbound SHAPE bootstrap nor its refreshable pre-deployment binding.",
    );
  }
  if (gateway.authorizerType !== "AWS_IAM")
    throw new Error("The P2P Gateway must retain AWS IAM authorization.");
  if (
    gateway.targets?.filter((target) => target.name === names.targetName)
      .length !== 1
  ) {
    throw new Error("Select one exact configured P2P Gateway tool target.");
  }
  // Keep unrelated tools; add one service-native, exact-ARN AWS IAM binding.
  const unrelated = (harness.tools ?? []).filter(
    (tool) => tool.name !== "sap-p2p-tools",
  );
  const existing = (harness.tools ?? []).find(
    (tool) => tool.name === "sap-p2p-tools",
  );
  const tool = {
    type: "agentcore_gateway",
    name: "sap-p2p-tools",
    config: { agentCoreGateway: { gatewayArn, outboundAuth: { awsIam: {} } } },
  };
  if (existing && JSON.stringify(existing) !== JSON.stringify(tool))
    throw new Error(
      "The existing named tool differs; review its exact Gateway binding before changing it.",
    );

  const policySources = [
    {
      name: policyNames.readPolicyName,
      description: "Permits the selected read-only P2P tools.",
      file: "read-tools.cedar",
    },
    {
      name: policyNames.writePolicyName,
      description:
        "Forbids Gateway note writes; human-approved requests use the separate inline client.",
      file: "approved-write.cedar",
    },
  ];
  const policies = await Promise.all(
    policySources.map(async (policy) => ({
      name: policy.name,
      description: policy.description,
      statement: exactGatewayStatement(
        (
          await readFile(join(root, "policies/p2p", policy.file), "utf8")
        ).trim(),
        gatewayArn,
        names.targetName,
      ),
      validationMode: "FAIL_ON_ANY_FINDINGS",
      enforcementMode: "ACTIVE",
      authorizationPhase: "INITIATE",
    })),
  );
  gateway.policyEngineConfiguration = {
    policyEngineName: names.policyName,
    mode: "ENFORCE",
  };
  config.policyEngines = [
    {
      name: names.policyName,
      description: "Permits P2P reads and explicitly forbids Gateway writes.",
      policies,
    },
  ];
  harness.tools = [...unrelated, tool];
  await writeNativeHarness(harnessPath, harness);
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);

  const evidence = {
    schemaVersion: "shape.m6-agentcore-policy-binding.v1",
    ...names,
    gatewayBound: true,
    policyMode: "ENFORCE",
    policyCount: policies.length,
    defaultDenyCoversNonMatchingWrites: true,
    harnessGatewayToolPresent: true,
    deploymentExecuted: false,
    rawCustomerEvidencePublished: false,
  };
  if (evidencePath !== undefined) {
    const outputPath = resolve(evidencePath);
    if (await pathExists(outputPath)) {
      const current = await readJson(outputPath);
      if (
        current.schemaVersion !== "shape.m6-agentcore-policy-binding.v1" ||
        current.deploymentExecuted !== false
      ) {
        throw new Error(
          "Refusing to replace evidence that is not a SHAPE pre-deployment binding record.",
        );
      }
    }
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, `${JSON.stringify(evidence, null, 2)}\n`);
  }
  return { config, evidence };
}

async function main() {
  const projectRoot = option("project-root");
  const gatewayArn = option("gateway-arn");
  const evidencePath = option("evidence");
  if (projectRoot === undefined || gatewayArn === undefined) {
    throw new Error("--project-root and --gateway-arn are required.");
  }
  const result = await bindP2PAgentCoreGateway({
    projectRoot,
    gatewayArn,
    evidencePath,
    projectName: option("project-name"),
    harnessName: option("harness-name"),
    gatewayName: option("gateway-name"),
    policyName: option("policy-name"),
    targetName: option("target-name"),
  });
  process.stdout.write(
    `${JSON.stringify(
      {
        status: "BOUND",
        projectName: result.evidence.projectName,
        policyMode: result.evidence.policyMode,
        policyCount: result.evidence.policyCount,
        nextCommand: `cd ${resolve(projectRoot)} && agentcore build --json`,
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
