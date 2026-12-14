import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, test } from "vitest";
import { parse } from "yaml";

import { createExistingCustomerFixture } from "../../scripts/create-customer-fixture.mjs";
import {
  DEFAULT_MODEL_ID,
  materializeP2PAgentCoreProject,
} from "../../scripts/materialize-p2p-agentcore-project.mjs";

const root = resolve(import.meta.dirname, "../..");
const FILESYSTEM_TEST_TIMEOUT_MS = 15_000;

async function copyActivatedAssets(customerRoot: string) {
  const { cp } = await import("node:fs/promises");
  await cp(
    join(root, "assets/p2p/skill-invoice-exception-triage"),
    join(customerRoot, "skills/invoice-exception-triage"),
    { recursive: true },
  );
  await cp(
    join(root, "assets/p2p/mcp-sap-odata-p2p"),
    join(customerRoot, "integrations/sap-odata-p2p"),
    { recursive: true },
  );
  await cp(
    join(root, "assets/p2p/evaluation-pack-invoice-exception-v1"),
    join(customerRoot, "evaluations/p2p"),
    { recursive: true },
  );
}

describe("M6 AgentCore materialization", () => {
  test("rejects an oversized physical Harness name before reading customer files", async () => {
    await expect(
      materializeP2PAgentCoreProject({
        customerRepository: "unused",
        projectDirectory: "unused",
        projectName: "A".repeat(20),
        harnessName: "B".repeat(20),
      }),
    ).rejects.toThrow("combined native Harness name");
  });

  test(
    "creates a native, customer-local project without changing the existing project",
    async () => {
      const workspace = await mkdtemp(join(tmpdir(), "shape-m6-agentcore-"));
      const customerRoot = join(workspace, "customer-repository");
      await createExistingCustomerFixture(customerRoot);
      await copyActivatedAssets(customerRoot);
      const original = await readFile(
        join(customerRoot, "agentcore/agentcore.json"),
        "utf8",
      );

      const projectRoot = join(customerRoot, "delivery/p2p-agentcore");
      await mkdir(join(projectRoot, "agentcore"), { recursive: true });
      await writeFile(
        join(projectRoot, "agentcore/agentcore.json"),
        `${JSON.stringify({
          name: "ShapeP2P",
          version: 2,
          managedBy: "CDK",
          runtimes: [],
          agentCoreGateways: [],
          harnesses: [],
        })}\n`,
      );

      const result = await materializeP2PAgentCoreProject({
        customerRepository: customerRoot,
        projectDirectory: "delivery/p2p-agentcore",
      });

      expect(result.evidence).toMatchObject({
        modelId: DEFAULT_MODEL_ID,
        memoryMode: "disabled",
        deploymentPhase: "BOOTSTRAP",
        policyMode: "PENDING_EXACT_GATEWAY_BINDING",
      });
      expect(result.config.agentCoreGateways).toHaveLength(1);
      expect(result.config.evaluators).toHaveLength(1);
      expect(result.config.policyEngines).toEqual([]);
      const gateways = result.config.agentCoreGateways as Array<
        Record<string, unknown>
      >;
      expect(gateways[0]?.policyEngineConfiguration).toBeUndefined();
      const writeTool = (
        gateways[0]?.targets as Array<{
          toolDefinitions: Array<{
            name: string;
            inputSchema: { properties: Record<string, unknown> };
          }>;
        }>
      )[0]?.toolDefinitions.find(
        (tool: { name: string }) =>
          tool.name === "odata_execute_approved_action",
      );
      expect(writeTool).toBeUndefined();
      const harness = parse(
        await readFile(
          join(projectRoot, "app/ShapeP2PHarness/harness.yaml"),
          "utf8",
        ),
      );
      expect(harness.tools).toMatchObject([
        {
          type: "inline_function",
          name: "request_invoice_note",
          config: {
            inlineFunction: {
              inputSchema: {
                required: [
                  "serviceId",
                  "entitySet",
                  "key",
                  "action",
                  "parameters",
                ],
              },
            },
          },
        },
      ]);
      expect(harness.allowedTools).not.toContain("*");
      expect(
        await readFile(join(customerRoot, "agentcore/agentcore.json"), "utf8"),
      ).toBe(original);
      expect(
        await readFile(
          join(projectRoot, "integrations/sap-odata-p2p/lambda_handler.py"),
          "utf8",
        ),
      ).toContain("Read-only Gateway transport");
      const systemPrompt = await readFile(
        join(projectRoot, "app/ShapeP2PHarness/system-prompt.md"),
        "utf8",
      );
      expect(systemPrompt).toContain("exactly one raw JSON object");
      expect(systemPrompt).toContain("Never use shell to read files");
      expect(systemPrompt).toContain(
        "booleans and identifiers are not consent",
      );
      const replay = await materializeP2PAgentCoreProject({
        customerRepository: customerRoot,
        projectDirectory: "delivery/p2p-agentcore",
      });
      expect(replay.config).toEqual(result.config);
      const customized = {
        ...result.config,
        tags: {
          ...(result.config.tags as Record<string, string>),
          "partner:owner": "partner-team",
        },
      };
      const customizedBytes = `${JSON.stringify(customized, null, 2)}\n`;
      await writeFile(
        join(projectRoot, "agentcore/agentcore.json"),
        customizedBytes,
      );
      await expect(
        materializeP2PAgentCoreProject({
          customerRepository: customerRoot,
          projectDirectory: "delivery/p2p-agentcore",
        }),
      ).rejects.toThrow("configuration was customized");
      expect(
        await readFile(join(projectRoot, "agentcore/agentcore.json"), "utf8"),
      ).toBe(customizedBytes);
    },
    FILESYSTEM_TEST_TIMEOUT_MS,
  );

  test(
    "defaults to Kimi K3 and accepts an operator-selected model",
    async () => {
      const workspace = await mkdtemp(join(tmpdir(), "shape-m6-model-"));
      const customerRoot = join(workspace, "customer-repository");
      await createExistingCustomerFixture(customerRoot);
      await copyActivatedAssets(customerRoot);

      const projectRoot = join(customerRoot, "delivery/p2p-agentcore");
      await mkdir(join(projectRoot, "agentcore"), { recursive: true });
      await writeFile(
        join(projectRoot, "agentcore/agentcore.json"),
        `${JSON.stringify({
          name: "ShapeP2P",
          version: 2,
          managedBy: "CDK",
          runtimes: [],
          agentCoreGateways: [],
          harnesses: [],
        })}\n`,
      );

      const selectedModel = "us.example.operator-selected-model";
      const result = await materializeP2PAgentCoreProject({
        customerRepository: customerRoot,
        projectDirectory: "delivery/p2p-agentcore",
        modelId: selectedModel,
      });
      const harness = parse(
        await readFile(
          join(projectRoot, "app/ShapeP2PHarness/harness.yaml"),
          "utf8",
        ),
      );

      expect(DEFAULT_MODEL_ID).toBe("us.moonshotai.kimi-k3");
      expect(result.evidence.modelId).toBe(selectedModel);
      expect(harness.model.bedrockModelConfig.modelId).toBe(selectedModel);
    },
    FILESYSTEM_TEST_TIMEOUT_MS,
  );
});
