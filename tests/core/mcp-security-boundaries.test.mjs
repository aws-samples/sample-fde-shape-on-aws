import { mkdtemp, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import * as shape from "../../packages/core/dist/index.js";
import {
  createDocumentCatalog,
  prepareDocumentEngagement,
} from "../../reference/partner-extension/workflow.mjs";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "shape-mcp-security-"));
  const catalog = await createDocumentCatalog(join(root, "catalog"));
  const prepared = await prepareDocumentEngagement(
    join(root, "authorized"),
    catalog,
  );
  const outside = await prepareDocumentEngagement(
    join(root, "outside"),
    catalog,
  );
  const discovery = shape.createBuilderDiscoveryReceipt({
    intent: {
      schemaVersion: "shape.builder-intent.v1",
      requestDigest: shape.sha256Bytes("Synthetic security boundary test."),
      useCaseAlias: "document-review",
      businessOutcome: "Review synthetic documents under bounded authority.",
      requiredCapabilities: ["evidence-freshness"],
      targetPlatforms: ["com.partner.document-runtime"],
      constraints: ["synthetic-only"],
    },
    candidates: prepared.selectedAssets.map(({ asset }) => ({
      assetRef: shape.assetRef(asset),
      artifactDigest: asset.source.digest,
      kind: asset.kind,
      recordType: asset.recordType,
      status: "APPROVED",
      displayName: asset.displayName,
      description: asset.description,
      matchedOn: ["synthetic-fixture"],
      prerequisites: asset.applicability.prerequisites,
      knownLimitations: asset.proof.knownLimitations,
    })),
  });
  // Deliberately construct receipts locally without any MCP approval call.
  const selectionApproval = shape.approveBuilderSelection({
    discovery,
    selectedAssetRefs: prepared.plan.assetRefs,
    approvedByAlias: "fixture-operator",
    approvedAt: "2026-11-19T00:00:00Z",
    mode: "EXTEND",
    approvalMechanism: "MCP_FORM_ELICITATION",
  });
  const planApproval = shape.approveBuilderPlan({
    approval: selectionApproval,
    plan: prepared.plan,
    approvedByAlias: "fixture-operator",
    approvedAt: "2026-11-19T00:00:00Z",
    approvalMechanism: "MCP_FORM_ELICITATION",
  });
  const apply = {
    repoRoot: prepared.repoRoot,
    plan: prepared.plan,
    recipe: prepared.recipe,
    selectedAssets: prepared.selectedAssets,
    discovery,
    selectionApproval,
    planApproval,
    confirm: true,
    activatedAt: "2026-11-19T00:00:00Z",
    actorAlias: "fixture-operator",
  };
  return { root, prepared, outside, apply };
}

async function connect(
  repoRoot,
  {
    support = true,
    response = { action: "accept", content: { approve: true } },
    env = {},
    cwd,
  } = {},
) {
  const client = new Client(
    { name: "synthetic-security-test", version: "1.0.0" },
    { capabilities: support ? { elicitation: { form: {} } } : {} },
  );
  const messages = [];
  if (support)
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      messages.push(request.params.message);
      return response;
    });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("packages/mcp-server/dist/index.js")],
    env: { ...(cwd ? {} : { SHAPE_REPOSITORY_ROOT: repoRoot }), ...env },
    ...(cwd ? { cwd } : {}),
    stderr: "pipe",
  });
  await client.connect(transport);
  return { client, messages };
}

describe("MCP host scope and fresh action approval", () => {
  it("confines workflow artifact destinations before approval or adapter access", async () => {
    const { prepared, outside, apply } = await fixture();
    const linked = join(prepared.repoRoot, "linked-artifacts");
    await symlink(outside.repoRoot, linked, "dir");
    const { client, messages } = await connect(prepared.repoRoot);
    const input = {
      repoRoot: prepared.repoRoot,
      discovery: apply.discovery,
      selectionApproval: apply.selectionApproval,
      inspection: {
        allowlist: ["README.md"],
        confirmedByAlias: "fixture-operator",
        useCaseAlias: "document-review",
      },
      recipe: prepared.recipe,
      mode: "EXTEND",
    };
    try {
      for (const artifactsRoot of [
        join(outside.repoRoot, "verified-assets"),
        `${prepared.repoRoot}/../outside/verified-assets`,
        join(linked, "verified-assets"),
      ]) {
        const denied = await client.callTool({
          name: "shape_workflow_prepare_activation",
          arguments: { ...input, artifactsRoot },
        });
        expect(denied.isError).toBe(true);
        expect(denied.content[0].text).toMatch(
          /authorized root|symbolic links/,
        );
      }
      expect(messages).toHaveLength(0);
      expect(await readdir(outside.repoRoot)).toEqual(["README.md"]);
      const inside = await client.callTool({
        name: "shape_workflow_prepare_activation",
        arguments: {
          ...input,
          artifactsRoot: join(prepared.repoRoot, "verified-assets"),
        },
      });
      // No service adapters are installed, but an in-workspace destination is
      // accepted by the scope guard and reaches the real approval boundary.
      expect(inside.isError).toBe(true);
      expect(inside.content[0].text).toMatch(
        /installed immutable artifact adapter/,
      );
      expect(messages).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  it("binds configured AWS customer primitives and workflows to the same host workspace", async () => {
    const { root, prepared, outside, apply } = await fixture();
    const configPath = join(root, "customer.json");
    await writeFile(
      configPath,
      JSON.stringify({
        repositoryRoot: prepared.repoRoot,
        region: "us-west-2",
        registryId: "synthetic-review-only",
        catalogProfile: "synthetic-never-resolve",
        artifactBucket: "synthetic-artifacts",
        artifactPrefix: "artifacts/",
      }),
    );
    const { client, messages } = await connect(prepared.repoRoot, {
      env: {
        SHAPE_WORKFLOW_CONFIG: configPath,
        SHAPE_WORKFLOW_ADAPTER_MODULE: resolve(
          "integrations/aws/configured-workflows.mjs",
        ),
        SHAPE_GATE_ADAPTER_MODULE: resolve(
          "reference/partner-extension/gates.mjs",
        ),
      },
    });
    try {
      const inspect = {
        repoRoot: prepared.repoRoot,
        allowlist: ["README.md"],
        confirmedByAlias: "fixture-operator",
        useCaseAlias: "document-review",
      };
      const allowed = await client.callTool({
        name: "shape_inspect_customer",
        arguments: inspect,
      });
      expect(allowed.isError).not.toBe(true);
      const outsideRoot = outside.repoRoot;
      const cases = [
        ["shape_inspect_customer", { ...inspect, repoRoot: outsideRoot }],
        [
          "shape_plan_activation",
          {
            repoRoot: outsideRoot,
            baseline: shape.inspectCustomer(inspect),
            selectedAssets: prepared.selectedAssets,
            recipe: prepared.recipe,
            mode: "EXTEND",
          },
        ],
        ["shape_apply_activation", { ...apply, repoRoot: outsideRoot }],
        [
          "shape_record_adaptation",
          {
            repoRoot: outsideRoot,
            assetRef: prepared.assetRef,
            planId: prepared.plan.planId,
            rationale: "Synthetic reviewed adaptation.",
            approvedByAlias: "fixture-operator",
            approvedAt: "2026-11-19T00:00:00Z",
            scope: "CUSTOMER_LOCAL",
            confirm: true,
          },
        ],
        [
          "shape_execute_verified_proof",
          {
            repoRoot: outsideRoot,
            assetRef: prepared.assetRef,
            planId: prepared.plan.planId,
            runId: "denied-outside",
            podAlias: "pod-test",
            engagementRef: "synthetic-review",
            assessedAt: "2026-11-19T00:00:00Z",
            gates: [
              { adapterId: "partner-document-validator", required: true },
            ],
          },
        ],
        [
          "shape_record_proof",
          {
            repoRoot: outsideRoot,
            assetRef: prepared.assetRef,
            planId: prepared.plan.planId,
            podAlias: "pod-test",
            engagementRef: "synthetic-review",
            assessedAt: "2026-11-19T00:00:00Z",
            checks: [
              {
                checkId: "test",
                checkType: "OTHER",
                required: true,
                outcome: "PASS",
                evidenceRef: "test",
              },
            ],
          },
        ],
        [
          "shape_prepare_promotion",
          {
            repoRoot: outsideRoot,
            candidateDir: join(root, "candidate"),
            asset: prepared.selectedAssets[0].asset,
            proposedVersion: "1.1.0",
            sourcePaths: ["README.md"],
            preparedAt: "2026-11-19T00:00:00Z",
            preparedByAlias: "fixture-operator",
            reproduction: "PARTNER_OWNED",
            scope: "REUSABLE",
          },
        ],
        ["shape_check_upstream", { repoRoot: outsideRoot, currentAssets: [] }],
        [
          "shape_workflow_inspect_activation",
          { repoRoot: outsideRoot, planId: prepared.plan.planId },
        ],
      ];
      for (const [name, arguments_] of cases) {
        const result = await client.callTool({ name, arguments: arguments_ });
        expect(result.isError, name).toBe(true);
        expect(result.content[0].text, name).toMatch(
          /host-authorized workspace/,
        );
      }
      expect(messages).toHaveLength(0);
      expect(await readdir(outsideRoot)).toEqual(["README.md"]);
    } finally {
      await client.close();
    }
  });

  it("defaults the executable's scope to its working directory", async () => {
    const { prepared, outside } = await fixture();
    const { client } = await connect(prepared.repoRoot, {
      cwd: prepared.repoRoot,
    });
    try {
      const inspect = {
        repoRoot: prepared.repoRoot,
        allowlist: ["README.md"],
        confirmedByAlias: "fixture-operator",
        useCaseAlias: "document-review",
      };
      expect(
        (
          await client.callTool({
            name: "shape_inspect_customer",
            arguments: inspect,
          })
        ).isError,
      ).not.toBe(true);
      expect(
        (
          await client.callTool({
            name: "shape_inspect_customer",
            arguments: { ...inspect, repoRoot: outside.repoRoot },
          })
        ).isError,
      ).toBe(true);
    } finally {
      await client.close();
    }
  });

  for (const [label, settings] of [
    ["declined", { response: { action: "decline" } }],
    [
      "false approval",
      { response: { action: "accept", content: { approve: false } } },
    ],
    ["unsupported elicitation", { support: false }],
  ]) {
    it(`does not install using locally fabricated receipts when confirmation is ${label}`, async () => {
      const { prepared, apply } = await fixture();
      const { client } = await connect(prepared.repoRoot, settings);
      try {
        const result = await client.callTool({
          name: "shape_apply_activation",
          arguments: apply,
        });
        expect(result.isError).toBe(true);
        expect(await readdir(prepared.repoRoot)).toEqual(["README.md"]);
      } finally {
        await client.close();
      }
    });
  }

  it("installs only after fresh exact-plan confirmation and rejects invalid receipts before prompting", async () => {
    const { prepared, apply } = await fixture();
    const { client, messages } = await connect(prepared.repoRoot);
    try {
      const invalid = await client.callTool({
        name: "shape_apply_activation",
        arguments: {
          ...apply,
          planApproval: { ...apply.planApproval, planId: "not-the-plan" },
        },
      });
      expect(invalid.isError).toBe(true);
      expect(messages).toHaveLength(0);
      const result = await client.callTool({
        name: "shape_apply_activation",
        arguments: apply,
      });
      expect(result.isError).not.toBe(true);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(prepared.repoRoot);
      expect(messages[0]).toContain(prepared.plan.planId);
      expect(messages[0]).toContain(prepared.assetRef.split("@")[0]);
      expect(JSON.parse(result.content[0].text).written).toHaveLength(2);
    } finally {
      await client.close();
    }
  });
});
