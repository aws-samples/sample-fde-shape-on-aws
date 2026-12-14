import {
  cp,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, test } from "vitest";
import { parse, stringify } from "yaml";

import { bindP2PAgentCoreGateway } from "../../scripts/bind-p2p-agentcore-gateway.mjs";
import { createExistingCustomerFixture } from "../../scripts/create-customer-fixture.mjs";
import { materializeP2PAgentCoreProject } from "../../scripts/materialize-p2p-agentcore-project.mjs";

const root = resolve(import.meta.dirname, "../..");
const FILESYSTEM_TEST_TIMEOUT_MS = 15_000;
const gatewayArn =
  "arn:aws:bedrock-agentcore:us-west-2:111122223333:gateway/shape-gateway";

async function projectFixture() {
  const workspace = await mkdtemp(join(tmpdir(), "shape-m6-bind-"));
  const customerRoot = join(workspace, "customer-repository");
  await createExistingCustomerFixture(customerRoot);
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
  await materializeP2PAgentCoreProject({
    customerRepository: customerRoot,
    projectDirectory: "delivery/p2p-agentcore",
  });
  return { workspace, projectRoot };
}

describe("M6 exact Gateway policy binding", () => {
  test("ships only the two authoritative typed Gateway policy templates", async () => {
    const directory = join(root, "reference/p2p/runtime-overlay/policies/p2p");
    expect((await readdir(directory)).sort()).toEqual([
      "approved-write.cedar",
      "read-tools.cedar",
    ]);
    for (const filename of ["approved-write.cedar", "read-tools.cedar"]) {
      const policy = await readFile(join(directory, filename), "utf8");
      expect(policy).toContain("principal is AgentCore::IamEntity");
      expect(policy).toContain("resource is AgentCore::Gateway");
    }
  });

  test(
    "binds policies to a partner-renamed target and rejects an absent target",
    async () => {
      const { projectRoot } = await projectFixture();
      const path = join(projectRoot, "agentcore/agentcore.json");
      const config = JSON.parse(await readFile(path, "utf8"));
      config.agentCoreGateways[0].targets[0].name = "PartnerInvoiceTools";
      await writeFile(path, JSON.stringify(config));
      await expect(
        bindP2PAgentCoreGateway({ projectRoot, gatewayArn }),
      ).rejects.toThrow("exact configured");
      const result = await bindP2PAgentCoreGateway({
        projectRoot,
        gatewayArn,
        targetName: "PartnerInvoiceTools",
      });
      const statements = result.config.policyEngines[0].policies.map(
        (policy: { statement: string }) => policy.statement,
      );
      expect(
        statements.every(
          (statement: string) =>
            statement.includes('AgentCore::Action::"PartnerInvoiceTools___') &&
            !statement.includes("SapP2PTools___"),
        ),
      ).toBe(true);
    },
    FILESYSTEM_TEST_TIMEOUT_MS,
  );

  test(
    "rejects policy templates containing unexpected tool targets",
    async () => {
      const { projectRoot } = await projectFixture();
      const path = join(projectRoot, "policies/p2p/read-tools.cedar");
      await writeFile(
        path,
        (await readFile(path, "utf8")).replaceAll(
          "SapP2PTools___",
          "OtherTools___",
        ),
      );
      await expect(
        bindP2PAgentCoreGateway({ projectRoot, gatewayArn }),
      ).rejects.toThrow("unexpected tool target");
    },
    FILESYSTEM_TEST_TIMEOUT_MS,
  );

  test(
    "fails closed when Gateway caller authentication has been weakened",
    async () => {
      const { projectRoot } = await projectFixture();
      const path = join(projectRoot, "agentcore/agentcore.json");
      const config = JSON.parse(await readFile(path, "utf8"));
      config.agentCoreGateways[0].authorizerType = "NONE";
      await writeFile(path, JSON.stringify(config));
      await expect(
        bindP2PAgentCoreGateway({ projectRoot, gatewayArn }),
      ).rejects.toThrow("AWS IAM");
    },
    FILESYSTEM_TEST_TIMEOUT_MS,
  );

  test(
    "binds all tool policies to one exact Gateway ARN",
    async () => {
      const { projectRoot } = await projectFixture();
      const harnessPath = join(projectRoot, "app/ShapeP2PHarness/harness.yaml");
      const harness = parse(await readFile(harnessPath, "utf8"));
      harness.tools = [
        {
          type: "agentcore_gateway",
          name: "sap-p2p-tools",
          config: {
            agentCoreGateway: { gatewayArn, outboundAuth: { awsIam: {} } },
          },
        },
      ];
      await writeFile(harnessPath, stringify(harness));

      const result = await bindP2PAgentCoreGateway({
        projectRoot,
        gatewayArn,
      });

      expect(result.config.policyEngines[0].policies).toHaveLength(2);
      expect(
        result.config.policyEngines[0].policies.map(
          (policy: { name: string }) => policy.name,
        ),
      ).toEqual(["ShapeP2P_Reads", "ShapeP2P_Notes"]);
      expect(result.evidence).toMatchObject({
        policyMode: "ENFORCE",
        defaultDenyCoversNonMatchingWrites: true,
      });
      expect(
        result.config.policyEngines[0].policies.every(
          (policy: { statement: string }) =>
            policy.statement.includes(
              `resource == AgentCore::Gateway::"${gatewayArn}"`,
            ) &&
            policy.statement.includes("principal is AgentCore::IamEntity") &&
            !policy.statement.includes("resource is AgentCore::Gateway"),
        ),
      ).toBe(true);
      expect(
        result.config.agentCoreGateways[0].policyEngineConfiguration,
      ).toEqual({
        policyEngineName: "ShapeP2PPolicy",
        mode: "ENFORCE",
      });

      const refreshed = await bindP2PAgentCoreGateway({
        projectRoot,
        gatewayArn,
      });
      expect(refreshed.config.policyEngines[0].policies).toHaveLength(2);
    },
    FILESYSTEM_TEST_TIMEOUT_MS,
  );
});
