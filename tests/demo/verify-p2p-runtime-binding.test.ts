import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";
import { stringify } from "yaml";

import {
  canonicalizeJson,
  digestTargetPaths,
  sha256Bytes,
} from "../../packages/core/src/index.js";
import { verifyP2PRuntimeBinding } from "../../scripts/verify-p2p-runtime-binding.mjs";

const assets = [
  {
    assetRef: "skill.invoice-exception-triage@1.0.0",
    paths: [
      "skills/invoice-exception-triage/SKILL.md",
      "skills/invoice-exception-triage/references/output-contract.md",
    ],
  },
  {
    assetRef: "mcp.sap-odata-p2p@1.0.0",
    paths: [
      "integrations/sap-odata-p2p/server.ts",
      "integrations/sap-odata-p2p/package.json",
    ],
  },
  {
    assetRef: "evaluation-pack.invoice-exception-v1@1.0.0",
    paths: [
      "evaluations/p2p/cases/invoice-exception-cases.jsonl",
      "evaluations/p2p/src/evaluators/trajectory.py",
    ],
  },
];

const adapterFiles = [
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

async function json(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "shape-runtime-binding-"));
  const customerRepository = join(root, "customer");
  const projectRoot = join(root, "project");
  const runtimeOverlay = join(root, "overlay");
  const evidence = join(root, "evidence");
  const entries = [];

  for (const asset of assets) {
    const digests = [];
    for (const path of asset.paths) {
      const bytes = Buffer.from(`${asset.assetRef}:${path}\n`);
      const customerPath = join(customerRepository, path);
      const projectPath = join(projectRoot, path);
      await mkdir(dirname(customerPath), { recursive: true });
      await mkdir(dirname(projectPath), { recursive: true });
      await writeFile(customerPath, bytes);
      await writeFile(projectPath, bytes);
      digests.push({ path, digest: sha256Bytes(bytes) });
    }
    entries.push({
      assetRef: asset.assetRef,
      state: "UNCHANGED",
      targetPaths: asset.paths,
      currentDigest: await digestTargetPaths(customerRepository, asset.paths),
      digestVerification: { status: "VERIFIED" },
    });
  }
  await json(join(customerRepository, ".shape/activation-manifest.json"), {
    schemaVersion: "shape.activation-manifest.v1",
    entries,
  });

  for (const path of adapterFiles) {
    const source = join(runtimeOverlay, path);
    await mkdir(dirname(source), { recursive: true });
    await writeFile(
      source,
      path.endsWith(".py")
        ? "def adapter():\n    return 'synthetic'\n"
        : `adapter:${path}\n`,
    );
    await mkdir(dirname(join(projectRoot, path)), { recursive: true });
    await cp(source, join(projectRoot, path));
  }
  await json(join(projectRoot, "agentcore/agentcore.json"), {
    name: "ShapeP2P",
    version: 2,
    harnesses: [{ name: "ShapeP2PHarness", path: "app/ShapeP2PHarness" }],
    agentCoreGateways: [{ name: "ShapeP2PGateway", authorizerType: "AWS_IAM" }],
    evaluators: [{ name: "P2PTrajectorySafety" }],
    policyEngines: [{ name: "ShapeP2PPolicy" }],
  });
  await writeFile(
    join(projectRoot, "app/ShapeP2PHarness/harness.yaml"),
    stringify({
      name: "ShapeP2PHarness",
      skills: [{ s3: { uri: "s3://synthetic-local-skills/bundle/" } }],
      tools: [
        {
          name: "sap-p2p-tools",
          type: "agentcore_gateway",
          config: {
            agentCoreGateway: {
              gatewayArn: "gateway-reference",
              outboundAuth: { awsIam: {} },
            },
          },
        },
      ],
    }),
  );
  await json(join(projectRoot, "agentcore/.cli/deployed-state.json"), {
    targets: {
      default: {
        resources: {
          harnesses: { ShapeP2PHarness: {} },
          evaluators: { P2PTrajectorySafety: {} },
          mcp: {
            gateways: { ShapeP2PGateway: { gatewayArn: "gateway-reference" } },
          },
          policies: { "ShapeP2PPolicy/P2PReadTools": {} },
        },
      },
    },
  });

  const skill = entries.find(
    (entry) => entry.assetRef === "skill.invoice-exception-triage@1.0.0",
  );
  await json(join(evidence, "materialization.json"), {
    schemaVersion: "shape.m6-agentcore-materialization.v1",
    copiedAssetKinds: ["SKILL", "MCP_SERVER", "EVALUATION_PACK"],
    deploymentExecuted: true,
    rawCustomerEvidencePublished: false,
  });
  await json(join(evidence, "skill-stage.json"), {
    schemaVersion: "shape.m6-harness-skill-stage.v1",
    assetRef: skill?.assetRef,
    activationDigest: skill?.currentDigest,
    allObjectsVersioned: true,
    customerOwnedStore: true,
    deploymentExecuted: true,
    rawCustomerEvidencePublished: false,
  });
  await json(join(evidence, "policy-binding.json"), {
    schemaVersion: "shape.m6-agentcore-policy-binding.v1",
    deploymentExecuted: true,
    gatewayBound: true,
    policyMode: "ENFORCE",
    defaultDenyCoversNonMatchingWrites: true,
    harnessGatewayToolPresent: true,
    rawCustomerEvidencePublished: false,
  });
  return {
    root,
    customerRepository,
    projectRoot,
    runtimeOverlay,
    materializationSummary: join(evidence, "materialization.json"),
    skillStageSummary: join(evidence, "skill-stage.json"),
    policyBindingSummary: join(evidence, "policy-binding.json"),
    output: join(evidence, "runtime-binding.json"),
  };
}

describe("P2P runtime binding verifier", () => {
  it("rejects matching customer/runtime edits that no longer match the activated manifest", async () => {
    const paths = await fixture();
    const target = "skills/invoice-exception-triage/SKILL.md";
    await writeFile(
      join(paths.customerRepository, target),
      "edited on both sides\n",
    );
    await writeFile(join(paths.projectRoot, target), "edited on both sides\n");
    await expect(verifyP2PRuntimeBinding(paths)).rejects.toThrow(
      "activated manifest digest",
    );
  });
  it("links exact activated assets and adapters to the deployed project", async () => {
    const paths = await fixture();

    const result = await verifyP2PRuntimeBinding(paths);

    expect(result).toMatchObject({
      status: "PASS",
      exactActivatedAssetsBound: true,
      managedHarnessConfigured: true,
      gatewayConfigured: true,
      customEvaluatorConfigured: true,
      policyEnforcementConfigured: true,
      customerIdentifiersIncluded: false,
      rawCustomerEvidenceIncluded: false,
    });
    expect(result.boundAssets).toHaveLength(3);
    expect(JSON.parse(await readFile(paths.output, "utf8"))).toEqual(result);
  });

  it("fails closed when deployed source differs from activated source", async () => {
    const paths = await fixture();
    await writeFile(
      join(paths.projectRoot, "integrations/sap-odata-p2p/server.ts"),
      "modified\n",
    );

    await expect(verifyP2PRuntimeBinding(paths)).rejects.toThrow(
      "differs from the activated customer source",
    );
  });
});
