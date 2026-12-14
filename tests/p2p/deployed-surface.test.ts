import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { describe, expect, it } from "vitest";
import { verifyDeployedP2PSurface } from "../../reference/p2p/deployed-surface.mjs";
import { canonicalizeJson } from "../../packages/core/dist/index.js";

async function fixture() {
  const projectRoot = await mkdtemp(join(tmpdir(), "shape-native-surface-"));
  await mkdir(join(projectRoot, "agentcore/.cli"), { recursive: true });
  await mkdir(join(projectRoot, "app/ShapeP2PHarness"), { recursive: true });
  await writeFile(
    join(projectRoot, "agentcore/agentcore.json"),
    JSON.stringify({
      version: 2,
      harnesses: [{ name: "ShapeP2PHarness", path: "app/ShapeP2PHarness" }],
      policyEngines: [
        {
          name: "ShapeP2PPolicy",
          policies: [
            { name: "P2PReadTools", statement: "synthetic-read-policy" },
            { name: "P2PApprovedWrite", statement: "synthetic-write-policy" },
          ],
        },
      ],
    }),
  );
  const tools = [
    {
      type: "agentcore_gateway",
      config: {
        agentCoreGateway: {
          gatewayArn: "gateway-ref",
          outboundAuth: { awsIam: {} },
        },
      },
    },
  ];
  const skills = [{ s3: { uri: "s3://synthetic-skills/content-addressed/" } }];
  const model = { bedrockModelConfig: { modelId: "synthetic-model" } };
  const limits = {
    maxIterations: 20,
    timeoutSeconds: 300,
    allowedTools: ["*"],
  };
  await writeFile(
    join(projectRoot, "app/ShapeP2PHarness/system-prompt.md"),
    "Synthetic invoice triage instructions.\n",
  );
  await writeFile(
    join(projectRoot, "app/ShapeP2PHarness/harness.yaml"),
    stringify({
      name: "ShapeP2PHarness",
      tools,
      skills,
      model,
      ...limits,
    }),
  );
  await writeFile(
    join(projectRoot, "agentcore/.cli/deployed-state.json"),
    JSON.stringify({
      targets: {
        default: {
          resources: {
            harnesses: {
              ShapeP2PHarness: {
                harnessId: "harness-ref",
                harnessArn: "harness-arn",
                harnessVersion: 2,
              },
            },
            mcp: {
              gateways: {
                ShapeP2PGateway: {
                  gatewayId: "gateway-id",
                  gatewayArn: "gateway-ref",
                },
              },
            },
            evaluators: {
              P2PTrajectorySafety: {
                evaluatorId: "evaluator-ref",
                evaluatorArn: "evaluator-arn",
              },
            },
            policyEngines: {
              ShapeP2PPolicy: {
                policyEngineArn: "engine-arn",
                policyEngineId: "engine-id",
              },
            },
            policies: {
              "ShapeP2PPolicy/P2PReadTools": {
                policyId: "read-policy",
                policyArn: "read-policy-arn",
              },
              "ShapeP2PPolicy/P2PApprovedWrite": {
                policyId: "write-policy",
                policyArn: "write-policy-arn",
              },
            },
          },
        },
      },
    }),
  );
  const responses: Record<string, any> = {
    GetHarnessCommand: {
      harness: {
        status: "READY",
        arn: "harness-arn",
        harnessVersion: "2",
        tools,
        skills,
        model,
        ...limits,
        systemPrompt: [{ text: "Synthetic invoice triage instructions.\n" }],
      },
    },
    GetGatewayCommand: {
      status: "READY",
      gatewayArn: "gateway-ref",
      authorizerType: "AWS_IAM",
      policyEngineConfiguration: {
        mode: "ENFORCE",
        arn: "engine-arn",
      },
    },
    GetEvaluatorCommand: {
      evaluatorId: "evaluator-ref",
      evaluatorArn: "evaluator-arn",
      evaluatorConfig: {
        codeBased: { lambdaConfig: { lambdaArn: "evaluator-function" } },
      },
    },
  };
  const client = {
    send: async (command: any) =>
      command.constructor.name === "GetPolicyCommand"
        ? responses[command.input.policyId]
        : responses[command.constructor.name],
  };
  responses["read-policy"] = {
    status: "ACTIVE",
    enforcementMode: "ACTIVE",
    policyArn: "read-policy-arn",
    definition: { cedar: { statement: "synthetic-read-policy" } },
  };
  responses["write-policy"] = {
    status: "ACTIVE",
    enforcementMode: "ACTIVE",
    policyArn: "write-policy-arn",
    definition: { cedar: { statement: "synthetic-write-policy" } },
  };
  return { projectRoot, responses, client };
}

describe("fresh native control-plane binding", () => {
  it("serializes optional SDK metadata and dates without weakening canonical JSON", async () => {
    const { projectRoot, client, responses } = await fixture();
    responses.GetEvaluatorCommand.$metadata = {
      requestId: "synthetic-request",
      cfId: undefined,
    };
    responses.GetEvaluatorCommand.createdAt = new Date("2026-11-16T00:00:00Z");
    const surface = await verifyDeployedP2PSurface(
      { projectRoot, region: "us-west-2" },
      client,
    );
    expect(() => canonicalizeJson(surface)).not.toThrow();
    expect(surface.evaluator).toMatchObject({
      $metadata: { requestId: "synthetic-request" },
      createdAt: "2026-11-16T00:00:00.000Z",
    });
    expect(JSON.stringify(surface)).not.toContain("cfId");
  });
  it("checks actual service model, skills, exact Gateway, evaluator and IAM/ENFORCE before invocation", async () => {
    const { projectRoot, client } = await fixture();
    await expect(
      verifyDeployedP2PSurface({ projectRoot, region: "us-west-2" }, client),
    ).resolves.toHaveProperty("harness");
  });
  it.each([
    "anonymous",
    "wrong-model",
    "stale-version",
    "wrong-policy",
    "wrong-skill",
    "wrong-policy-statement",
    "inactive-policy",
    "wrong-prompt",
    "wrong-limits",
    "wrong-allowed-tools",
  ])("fails closed for %s service configuration", async (change) => {
    const { projectRoot, client, responses } = await fixture();
    if (change === "anonymous")
      responses.GetGatewayCommand.authorizerType = "NONE";
    if (change === "wrong-model")
      responses.GetHarnessCommand.harness.model.bedrockModelConfig.modelId =
        "changed";
    if (change === "stale-version")
      responses.GetHarnessCommand.harness.harnessVersion = "1";
    if (change === "wrong-policy")
      responses.GetGatewayCommand.policyEngineConfiguration.mode = "LOG_ONLY";
    if (change === "wrong-skill")
      responses.GetHarnessCommand.harness.skills = [
        { s3: { uri: "s3://different/skill/" } },
      ];
    if (change === "wrong-policy-statement")
      responses["read-policy"].definition.cedar.statement = "changed";
    if (change === "inactive-policy")
      responses["write-policy"].enforcementMode = "LOG_ONLY";
    if (change === "wrong-prompt")
      responses.GetHarnessCommand.harness.systemPrompt = [{ text: "Changed." }];
    if (change === "wrong-limits")
      responses.GetHarnessCommand.harness.maxIterations = 12;
    if (change === "wrong-allowed-tools")
      responses.GetHarnessCommand.harness.allowedTools = ["@builtin"];
    await expect(
      verifyDeployedP2PSurface({ projectRoot, region: "us-west-2" }, client),
    ).rejects.toThrow("live service configuration");
  });
});
