import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CloudFormationClient,
  DescribeStacksCommand,
} from "@aws-sdk/client-cloudformation";
import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { nativeNames, nativePolicyNames } from "./native-project.mjs";

/**
 * CLI v1 retains a stack pointer, not a complete resource cache. Resolve only
 * exact named exports from that deployed stack; never fabricate CLI state.
 * Legacy cache reads remain diagnostics and require the live service gate.
 */
export async function readNativeDeployment(options, client) {
  const names = nativeNames(options);
  const policyNames = nativePolicyNames(options);
  const state = JSON.parse(
    await readFile(
      join(options.projectRoot, "agentcore/.cli/deployed-state.json"),
      "utf8",
    ),
  );
  const target = state.targets?.default;
  if (!target?.stackArn) {
    if (!target?.resources?.harnesses)
      throw new Error(
        "Native deployment omitted its stack pointer and resources.",
      );
    return { resources: target.resources, source: "LEGACY_STATE_DIAGNOSTIC" };
  }
  const stackName = `AgentCore-${names.projectName}-default`;
  const match =
    /^arn:(aws|aws-us-gov|aws-cn):cloudformation:([a-z0-9-]+):(\d{12}):stack\/([^/]+)\/[^/]+$/.exec(
      target.stackArn,
    );
  if (
    !match ||
    match[4] !== stackName ||
    (options.region && match[2] !== options.region)
  )
    throw new Error(
      "The native stack pointer differs from the selected project/Region.",
    );
  const cfn =
    client ??
    new CloudFormationClient({
      region: match[2],
      credentials: defaultProvider({
        ...(options.profile ? { profile: options.profile } : {}),
      }),
    });
  const stacks = (
    await cfn.send(new DescribeStacksCommand({ StackName: target.stackArn }))
  ).Stacks;
  const stack = stacks?.[0];
  if (
    stacks?.length !== 1 ||
    stack.StackId !== target.stackArn ||
    stack.StackName !== stackName ||
    !["CREATE_COMPLETE", "UPDATE_COMPLETE"].includes(stack.StackStatus)
  )
    throw new Error("The selected native stack is not a completed deployment.");
  function field(kind, name, suffix, required = true) {
    const matches = (stack.Outputs ?? []).filter(
      (output) =>
        output.ExportName ===
        `${stackName}-${kind}-${name.replaceAll("_", "-")}-${suffix}`,
    );
    if (matches.length === 0 && !required) return undefined;
    if (matches.length !== 1 || !matches[0].OutputValue)
      throw new Error(
        `Native deployment omitted or duplicated ${kind}/${name}/${suffix}.`,
      );
    if (
      suffix === "Arn" &&
      !matches[0].OutputValue.startsWith(
        `arn:${match[1]}:bedrock-agentcore:${match[2]}:${match[3]}:`,
      )
    )
      throw new Error(
        "A selected native resource is outside the deployed account/Region.",
      );
    return matches[0].OutputValue;
  }
  const resources = {
    harnesses: {
      [names.harnessName]: {
        harnessId: field("Harness", names.harnessName, "Id"),
        harnessArn: field("Harness", names.harnessName, "Arn"),
        harnessVersion: field("Harness", names.harnessName, "Version"),
      },
    },
    evaluators: {
      [names.evaluatorName]: {
        evaluatorId: field("Evaluator", names.evaluatorName, "Id"),
        evaluatorArn: field("Evaluator", names.evaluatorName, "Arn"),
      },
    },
    mcp: {
      gateways: {
        [names.gatewayName]: {
          gatewayId: field("Gateway", names.gatewayName, "Id"),
          gatewayArn: field("Gateway", names.gatewayName, "Arn"),
          gatewayUrl: field("Gateway", names.gatewayName, "Url"),
        },
      },
    },
  };
  const engineArn = field("PolicyEngine", names.policyName, "Arn", false);
  if (engineArn)
    resources.policyEngines = {
      [names.policyName]: {
        policyEngineArn: engineArn,
        policyEngineId: field("PolicyEngine", names.policyName, "Id"),
      },
    };
  if (engineArn)
    resources.policies = Object.fromEntries(
      [policyNames.readPolicyName, policyNames.writePolicyName].map((name) => [
        `${names.policyName}/${name}`,
        {
          policyId: field("Policy", `${names.policyName}-${name}`, "Id"),
          policyArn: field("Policy", `${names.policyName}-${name}`, "Arn"),
        },
      ]),
    );
  return { resources, source: "LIVE_CLOUDFORMATION_EXPORTS" };
}
