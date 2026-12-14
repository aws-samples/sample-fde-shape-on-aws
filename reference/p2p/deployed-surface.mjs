import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  canonicalizeJson,
  resolveInsideWithoutSymlinks,
} from "../../packages/core/dist/index.js";
import {
  BedrockAgentCoreControlClient,
  GetHarnessCommand,
  GetGatewayCommand,
  GetEvaluatorCommand,
  GetPolicyCommand,
} from "@aws-sdk/client-bedrock-agentcore-control";
import {
  nativeNames,
  readNativeHarness,
} from "../../scripts/lib/native-project.mjs";
import { readNativeDeployment } from "../../scripts/lib/native-deployment.mjs";

/** Read live control-plane configuration before allowing any invocation. */
export async function verifyDeployedP2PSurface(options, client) {
  const names = nativeNames(options);
  const {
    harness: local,
    config,
    path,
  } = await readNativeHarness(options.projectRoot, names.harnessName);
  const expectedPrompt = local.systemPrompt ?? [
    {
      text: await readFile(
        await resolveInsideWithoutSymlinks(dirname(path), "system-prompt.md"),
        "utf8",
      ),
    },
  ];
  const { resources } = await readNativeDeployment(options);
  const harness = resources?.harnesses?.[names.harnessName];
  const gateway = resources?.mcp?.gateways?.[names.gatewayName];
  const evaluator = resources?.evaluators?.[names.evaluatorName];
  const engine = resources?.policyEngines?.[names.policyName];
  const selectedPolicies = config.policyEngines?.find(
    (entry) => entry.name === names.policyName,
  )?.policies;
  if (
    !harness?.harnessId ||
    !gateway?.gatewayId ||
    !evaluator?.evaluatorId ||
    !engine?.policyEngineArn ||
    !engine.policyEngineId ||
    selectedPolicies?.length !== 2 ||
    selectedPolicies.some(
      (policy) =>
        !resources.policies?.[`${names.policyName}/${policy.name}`]?.policyId,
    )
  )
    throw new Error(
      "Native deployment omitted the selected Harness, Gateway, evaluator or policy engine.",
    );
  const control =
    client ??
    new BedrockAgentCoreControlClient({
      region: options.region,
      credentials: defaultProvider({
        ...(options.profile ? { profile: options.profile } : {}),
      }),
    });
  const [h, g, e] = await Promise.all([
    control.send(new GetHarnessCommand({ harnessId: harness.harnessId })),
    control.send(
      new GetGatewayCommand({ gatewayIdentifier: gateway.gatewayId }),
    ),
    control.send(
      new GetEvaluatorCommand({
        evaluatorId: evaluator.evaluatorId,
        includedData: "ALL_DATA",
      }),
    ),
  ]);
  const policies = await Promise.all(
    selectedPolicies.map((policy) =>
      control.send(
        new GetPolicyCommand({
          policyEngineId: engine.policyEngineId,
          policyId:
            resources.policies[`${names.policyName}/${policy.name}`].policyId,
        }),
      ),
    ),
  );
  const actual = h.harness;
  const expectedTools = (local.tools ?? []).filter(
    (tool) => tool.type === "agentcore_gateway",
  );
  const expectedSkills = (local.skills ?? []).filter((skill) => skill.s3);
  const checks = {
    "harness-ready": actual?.status === "READY",
    "harness-identity": actual?.arn === harness.harnessArn,
    "harness-iam": actual?.authorizerConfiguration === undefined,
    "harness-model":
      actual?.model?.bedrockModelConfig?.modelId ===
      local.model?.bedrockModelConfig?.modelId,
    "harness-version":
      harness.harnessVersion === undefined ||
      String(actual?.harnessVersion) === String(harness.harnessVersion),
    "harness-prompt":
      canonicalizeJson(actual?.systemPrompt ?? []) ===
      canonicalizeJson(expectedPrompt),
    "harness-limits":
      actual?.maxIterations === local.maxIterations &&
      actual?.timeoutSeconds === local.timeoutSeconds,
    "harness-allowed-tools":
      canonicalizeJson(actual?.allowedTools ?? []) ===
      canonicalizeJson(local.allowedTools ?? []),
    "harness-gateway-tool":
      expectedTools.length > 0 &&
      expectedTools.every((tool) =>
        actual?.tools?.some(
          (remote) =>
            remote.type === tool.type &&
            remote.config?.agentCoreGateway?.gatewayArn ===
              tool.config?.agentCoreGateway?.gatewayArn &&
            remote.config?.agentCoreGateway?.outboundAuth?.awsIam !== undefined,
        ),
      ),
    "harness-skill":
      expectedSkills.length > 0 &&
      expectedSkills.every((skill) =>
        actual?.skills?.some((remote) => remote.s3?.uri === skill.s3.uri),
      ),
    "gateway-ready": g.status === "READY",
    "gateway-identity": g.gatewayArn === gateway.gatewayArn,
    "gateway-iam": g.authorizerType === "AWS_IAM",
    "gateway-enforce": g.policyEngineConfiguration?.mode === "ENFORCE",
    "gateway-engine":
      g.policyEngineConfiguration?.arn === engine.policyEngineArn,
    "evaluator-identity":
      e.evaluatorId === evaluator.evaluatorId &&
      e.evaluatorArn === evaluator.evaluatorArn,
    "evaluator-code": !!e.evaluatorConfig?.codeBased?.lambdaConfig?.lambdaArn,
    "active-exact-policies": policies.every(
      (policy, index) =>
        policy.status === "ACTIVE" &&
        policy.enforcementMode === "ACTIVE" &&
        policy.policyArn ===
          resources.policies[
            `${names.policyName}/${selectedPolicies[index].name}`
          ].policyArn &&
        (
          policy.definition?.cedar?.statement ??
          policy.definition?.policy?.statement
        )?.trim() === selectedPolicies[index].statement.trim(),
    ),
  };
  const failedChecks = Object.entries(checks)
    .filter(([, passed]) => !passed)
    .map(([name]) => name);
  if (failedChecks.length)
    throw new Error(
      `The live service configuration differs from the selected, IAM-authenticated reference deployment. Failed checks: ${failedChecks.join(", ")}.`,
    );
  // AWS SDK responses contain optional undefined transport metadata and Date
  // objects. Preserve their JSON wire representation at this adapter boundary;
  // do not weaken the kernel's strict canonical-JSON contract.
  return JSON.parse(
    JSON.stringify({ harness: actual, gateway: g, evaluator: e, policies }),
  );
}
