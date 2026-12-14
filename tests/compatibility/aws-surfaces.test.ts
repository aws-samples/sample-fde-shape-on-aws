import { AgentRegistryClient } from "@aws-sdk/client-agent-registry";
import { BedrockAgentCoreClient } from "@aws-sdk/client-bedrock-agentcore";
import { BedrockAgentCoreControlClient } from "@aws-sdk/client-bedrock-agentcore-control";
import { App, Stack } from "aws-cdk-lib";
import { CfnRegistry, CfnRegistryRecord } from "aws-cdk-lib/aws-agentregistry";
import { CfnHarness } from "aws-cdk-lib/aws-bedrockagentcore";
import { describe, expect, it } from "vitest";

describe("pinned AWS surfaces", () => {
  it("exports the current Registry and AgentCore SDK clients", () => {
    expect(AgentRegistryClient).toBeTypeOf("function");
    expect(BedrockAgentCoreClient).toBeTypeOf("function");
    expect(BedrockAgentCoreControlClient).toBeTypeOf("function");
  });

  it("synthesizes stable Registry and Harness L1 resources", () => {
    const stack = new Stack(new App(), "Compatibility");
    new CfnRegistry(stack, "Registry", {
      name: "shape-compatibility",
    });
    new CfnRegistryRecord(stack, "Record", {
      registryId: "shape-compatibility",
      name: "shape.compatibility",
      recordType: "CUSTOM",
      recordVersion: "1.0.0",
      description: "Compile-time compatibility record",
      descriptors: { custom: { data: "{}" } },
    });
    new CfnHarness(stack, "Harness", {
      harnessName: "shapeCompatibility",
      executionRoleArn: stack.formatArn({
        service: "iam",
        resource: "role",
        resourceName: "ShapeCompatibility",
      }),
      model: {
        bedrockModelConfig: { modelId: "model-selected-at-deployment" },
      },
    });
    expect(stack.node.children.length).toBeGreaterThan(0);
  });
});
