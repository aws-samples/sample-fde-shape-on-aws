import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { readNativeDeployment } from "../../scripts/lib/native-deployment.mjs";

const stackName = "AgentCore-ShapeP2P-default";
const stackArn = `arn:aws:cloudformation:us-west-2:111122223333:stack/${stackName}/synthetic-owned-id`;
const resourceArn = (path: string) =>
  `arn:aws:bedrock-agentcore:us-west-2:111122223333:${path}`;

async function fixture() {
  const projectRoot = await mkdtemp(
    join(tmpdir(), "shape-current-deployment-"),
  );
  const path = join(projectRoot, "agentcore/.cli/deployed-state.json");
  await mkdir(join(projectRoot, "agentcore/.cli"), { recursive: true });
  await writeFile(
    path,
    JSON.stringify({
      targets: { default: { stackArn, resources: { credentials: {} } } },
    }),
  );
  const fields = [
    ["Harness", "ShapeP2PHarness", "Id", "synthetic-harness"],
    [
      "Harness",
      "ShapeP2PHarness",
      "Arn",
      resourceArn("harness/synthetic-harness"),
    ],
    ["Harness", "ShapeP2PHarness", "Version", "2"],
    ["Evaluator", "P2PTrajectorySafety", "Id", "synthetic-evaluator"],
    [
      "Evaluator",
      "P2PTrajectorySafety",
      "Arn",
      resourceArn("evaluator/synthetic-evaluator"),
    ],
    ["Gateway", "ShapeP2PGateway", "Id", "synthetic-gateway"],
    [
      "Gateway",
      "ShapeP2PGateway",
      "Arn",
      resourceArn("gateway/synthetic-gateway"),
    ],
    ["Gateway", "ShapeP2PGateway", "Url", "https://synthetic.example/mcp"],
    [
      "PolicyEngine",
      "ShapeP2PPolicy",
      "Arn",
      resourceArn("policy-engine/synthetic-engine"),
    ],
    ["PolicyEngine", "ShapeP2PPolicy", "Id", "synthetic-engine"],
    ["Policy", "ShapeP2PPolicy-ShapeP2P_Reads", "Id", "read-policy"],
    [
      "Policy",
      "ShapeP2PPolicy-ShapeP2P_Reads",
      "Arn",
      resourceArn("policy-engine/synthetic-engine/policy/read-policy"),
    ],
    ["Policy", "ShapeP2PPolicy-ShapeP2P_Notes", "Id", "write-policy"],
    [
      "Policy",
      "ShapeP2PPolicy-ShapeP2P_Notes",
      "Arn",
      resourceArn("policy-engine/synthetic-engine/policy/write-policy"),
    ],
  ];
  const stack = {
    StackName: stackName,
    StackId: stackArn,
    StackStatus: "CREATE_COMPLETE",
    Outputs: fields.map(([kind, name, suffix, value], index) => ({
      OutputKey: `UnstableLogicalId${index}`,
      OutputValue: value,
      ExportName: `${stackName}-${kind}-${name!.replaceAll("_", "-")}-${suffix}`,
    })),
  };
  const client = {
    send: async (command: any) => {
      expect(command.constructor.name).toBe("DescribeStacksCommand");
      expect(command.input.StackName).toBe(stackArn);
      return { Stacks: [stack] };
    },
  };
  return { projectRoot, path, stack, client };
}

describe("current CLI stack-pointer resolution", () => {
  test("reads exact live exports without rewriting the CLI's state", async () => {
    const { projectRoot, path, client } = await fixture();
    const original = await readFile(path, "utf8");
    const result = await readNativeDeployment(
      { projectRoot, region: "us-west-2" },
      client,
    );
    expect(result.source).toBe("LIVE_CLOUDFORMATION_EXPORTS");
    expect(result.resources.harnesses.ShapeP2PHarness.harnessVersion).toBe("2");
    expect(
      result.resources.policyEngines.ShapeP2PPolicy.policyEngineArn,
    ).toContain("policy-engine/");
    expect(await readFile(path, "utf8")).toBe(original);
  });

  test.each(["CREATE_IN_PROGRESS", "ROLLBACK_COMPLETE"])(
    "rejects incomplete/failed stacks: %s",
    async (status) => {
      const { projectRoot, stack, client } = await fixture();
      stack.StackStatus = status;
      await expect(
        readNativeDeployment({ projectRoot }, client),
      ).rejects.toThrow("completed deployment");
    },
  );

  test.each(["missing", "duplicate"])(
    "rejects %s exact exports",
    async (mode) => {
      const { projectRoot, stack, client } = await fixture();
      if (mode === "missing") stack.Outputs.shift();
      else stack.Outputs.push({ ...stack.Outputs[0]! });
      await expect(
        readNativeDeployment({ projectRoot }, client),
      ).rejects.toThrow("omitted or duplicated");
    },
  );

  test("rejects a changed stack pointer or cross-account resource", async () => {
    const { projectRoot, stack, client } = await fixture();
    await expect(
      readNativeDeployment({ projectRoot, region: "us-east-1" }, client),
    ).rejects.toThrow("project/Region");
    stack.Outputs[1]!.OutputValue = resourceArn(
      "harness/synthetic-harness",
    ).replace("111122223333", "444455556666");
    await expect(readNativeDeployment({ projectRoot }, client)).rejects.toThrow(
      "outside",
    );
    stack.StackId = `${stackArn}-other`;
    await expect(readNativeDeployment({ projectRoot }, client)).rejects.toThrow(
      "completed deployment",
    );
  });
});
