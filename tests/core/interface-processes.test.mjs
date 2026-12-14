import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import {
  applyActivation,
  approveBuilderPlan,
  approveBuilderSelection,
  assetRef,
  canonicalizeJson,
  checkUpstream,
  createBuilderDiscoveryReceipt,
  executeVerifiedProof,
  inspectCustomer,
  planActivation,
  preparePromotion,
  recordAdaptation,
  sha256Bytes,
} from "../../packages/core/dist/index.js";
import {
  createDocumentCatalog,
  documentGateRegistry,
  prepareDocumentEngagement,
} from "../../reference/partner-extension/workflow.mjs";

// Use the installed npm/workspace links, not only the direct source entry paths.
const cliPath = resolve("node_modules/.bin/shape");
const adapterPath = resolve("reference/partner-extension/gates.mjs");
const approvedAt = "2026-11-16T20:00:00.000Z";

async function cli(root, command, input, extra = []) {
  const path = join(root, `request-${command}-${crypto.randomUUID()}.json`);
  await writeFile(path, canonicalizeJson(input), { mode: 0o600 });
  return cliArgs([command, path, ...extra]);
}

function cliArgs(args) {
  const result = spawnSync(cliPath, [...args, "--json"], {
    encoding: "utf8",
    timeout: 15000,
    env: {
      ...process.env,
      PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ""}`,
    },
  });
  if (result.error || result.status !== 0)
    throw new Error(result.error?.message ?? result.stderr);
  return JSON.parse(result.stdout);
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "shape-interface-processes-"));
  const catalog = await createDocumentCatalog(join(root, "catalog"));
  const prepared = await prepareDocumentEngagement(
    join(root, "customer"),
    catalog,
  );
  const discovery = createBuilderDiscoveryReceipt({
    intent: {
      schemaVersion: "shape.builder-intent.v1",
      requestDigest: sha256Bytes("Synthetic interface qualification fixture."),
      useCaseAlias: "document-review",
      businessOutcome: "Qualify transport behavior with synthetic documents.",
      requiredCapabilities: ["evidence-freshness"],
      targetPlatforms: ["com.partner.document-runtime"],
      constraints: ["synthetic-fixture-only"],
    },
    candidates: prepared.selectedAssets.map(({ asset }) => ({
      assetRef: assetRef(asset),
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
  return { root, catalog, prepared, discovery };
}

async function stdioClient(withGates = true, repoRoot = process.cwd()) {
  const client = new Client(
    { name: "shape-interface-qualification", version: "1.0.0" },
    { capabilities: { elicitation: { form: {} } } },
  );
  let approvals = 0;
  client.setRequestHandler(ElicitRequestSchema, async () => {
    // Synthetic protocol test response, not an independently reviewed human approval.
    approvals += 1;
    return { action: "accept", content: { approve: true } };
  });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("node_modules/@project-shape/mcp-server/dist/index.js")],
    env: {
      SHAPE_REPOSITORY_ROOT: repoRoot,
      ...(withGates ? { SHAPE_GATE_ADAPTER_MODULE: adapterPath } : {}),
    },
    stderr: "pipe",
  });
  await client.connect(transport);
  return {
    client,
    approvals: () => approvals,
    async call(name, arguments_) {
      const response = await client.callTool({ name, arguments: arguments_ });
      if (response.isError)
        throw new Error(response.content.map((item) => item.text).join("\n"));
      return JSON.parse(response.content[0].text);
    },
  };
}

describe("real SHAPE entry points, not recording wrappers", () => {
  for (const surface of ["CLI_PROCESS", "MCP_STDIO", "CORE_API"]) {
    it(`${surface}: installs, validates, adapts, rejects a failed gate and prepares reusable code with rationale`, async () => {
      const { root, catalog, prepared, discovery } = await fixture();
      const { repoRoot, selectedAssets, recipe } = prepared;
      const mcp =
        surface === "MCP_STDIO" ? await stdioClient(true, repoRoot) : undefined;
      const dispatch = async (command, tool, input, api, extra = []) => {
        if (surface === "CLI_PROCESS") return cli(root, command, input, extra);
        if (mcp) return mcp.call(tool, input);
        return api(input);
      };
      try {
        const baseline = await dispatch(
          "inspect",
          "shape_inspect_customer",
          {
            repoRoot,
            allowlist: ["README.md"],
            confirmedByAlias: "fixture-owner",
            useCaseAlias: "document-review",
          },
          inspectCustomer,
        );
        const planInput = {
          repoRoot,
          baseline,
          selectedAssets,
          recipe,
          mode: "EXTEND",
        };
        const plan = await dispatch(
          "plan",
          "shape_plan_activation",
          planInput,
          planActivation,
        );
        // Also compare the actual transport's canonical result to the public core API.
        expect(canonicalizeJson(plan)).toBe(
          canonicalizeJson(await planActivation(planInput)),
        );
        const selectionInput = {
          discovery,
          selectedAssetRefs: selectedAssets.map(({ asset }) => assetRef(asset)),
          approvedByAlias: "fixture-owner",
          mode: "EXTEND",
        };
        const discoveryPath = join(root, "discovery.json");
        await writeFile(discoveryPath, canonicalizeJson(discovery));
        const selectionApproval = mcp
          ? await mcp.call("shape_approve_asset_selection", selectionInput)
          : surface === "CLI_PROCESS"
            ? cliArgs([
                "builder",
                "approve-selection",
                discoveryPath,
                "--asset",
                ...selectionInput.selectedAssetRefs,
                "--approved-by",
                "fixture-owner",
                "--approved-at",
                approvedAt,
                "--mode",
                "EXTEND",
              ])
            : approveBuilderSelection({
                ...selectionInput,
                approvedAt,
                approvalMechanism: "TERMINAL_CONFIRMATION",
              });
        const selectionPath = join(root, "selection.json");
        const planPath = join(root, "plan.json");
        await writeFile(selectionPath, canonicalizeJson(selectionApproval));
        await writeFile(planPath, canonicalizeJson(plan));
        const planApproval = mcp
          ? await mcp.call("shape_approve_activation_plan", {
              selectionApproval,
              plan,
              approvedByAlias: "fixture-owner",
            })
          : surface === "CLI_PROCESS"
            ? cliArgs([
                "builder",
                "approve-plan",
                selectionPath,
                planPath,
                "--approved-by",
                "fixture-owner",
                "--approved-at",
                approvedAt,
              ])
            : approveBuilderPlan({
                approval: selectionApproval,
                plan,
                approvedByAlias: "fixture-owner",
                approvedAt,
                approvalMechanism: "TERMINAL_CONFIRMATION",
              });
        const applyInput = {
          repoRoot,
          plan,
          recipe,
          selectedAssets,
          confirm: true,
          activatedAt: mcp ? new Date().toISOString() : approvedAt,
          actorAlias: "fixture-owner",
          ...(mcp ? { discovery, selectionApproval, planApproval } : {}),
        };
        await expect(
          dispatch(
            "apply",
            "shape_apply_activation",
            { ...applyInput, confirm: false },
            (input) =>
              applyActivation({ ...input, executionMode: "AUTOMATION" }),
          ),
        ).rejects.toThrow();
        if (mcp)
          await expect(
            mcp.call("shape_apply_activation", {
              ...applyInput,
              planApproval: { ...planApproval, planId: "wrong-plan" },
            }),
          ).rejects.toThrow();
        const applied = await dispatch(
          "apply",
          "shape_apply_activation",
          applyInput,
          (input) => applyActivation({ ...input, executionMode: "AUTOMATION" }),
        );
        expect(applied.written).toHaveLength(2);
        expect(await readFile(join(repoRoot, "README.md"), "utf8")).toContain(
          "Existing synthetic",
        );
        expect(
          await readFile(join(repoRoot, "document-review/DECISION.md"), "utf8"),
        ).toContain("Alternative rejected:");
        await writeFile(
          join(repoRoot, "fixture.json"),
          '{"ageDays":10,"expected":"ACCEPT"}',
        );
        const proofInput = {
          repoRoot,
          assetRef: prepared.assetRef,
          planId: plan.planId,
          runId: "interface-positive",
          podAlias: "pod-alpha",
          engagementRef: "eng-interface",
          assessedAt: approvedAt,
          overlayPaths: ["fixture.json"],
          gates: [{ adapterId: "partner-document-validator", required: true }],
        };
        const prove = (input) =>
          dispatch(
            "proof-verify",
            "shape_execute_verified_proof",
            input,
            (request) => executeVerifiedProof(request, documentGateRegistry()),
            ["--adapter-module", adapterPath],
          );
        if (mcp)
          await expect(
            mcp.call("shape_execute_verified_proof", {
              ...proofInput,
              result: "PROVEN",
            }),
          ).rejects.toThrow();
        expect((await prove(proofInput)).result).toBe("PROVEN");
        await writeFile(
          join(repoRoot, "document-review/policy.json"),
          '{"maxAgeDays":14}',
        );
        await expect(
          prove({ ...proofInput, runId: "unapproved-change" }),
        ).rejects.toThrow();
        const adaptation = await dispatch(
          "adapt",
          "shape_record_adaptation",
          {
            repoRoot,
            assetRef: prepared.assetRef,
            planId: plan.planId,
            rationale: "Approved synthetic fourteen-day freshness threshold.",
            approvedByAlias: "fixture-owner",
            approvedAt,
            scope: "CUSTOMER_LOCAL",
            confirm: true,
          },
          recordAdaptation,
        );
        expect(
          (
            await prove({
              ...proofInput,
              runId: "approved-change",
              adaptationRef: adaptation.adaptationId,
            })
          ).result,
        ).toBe("PROVEN");
        await writeFile(
          join(repoRoot, "fixture.json"),
          '{"ageDays":20,"expected":"ACCEPT"}',
        );
        const failed = await prove({
          ...proofInput,
          runId: "deliberately-invalid-result",
          adaptationRef: adaptation.adaptationId,
        });
        expect(failed.result).toBe("NOT_PROVEN");
        expect(failed.checks[0].outcome).toBe("FAIL");
        const reproduction = await createDocumentCatalog(
          join(root, "synthetic-reproduction"),
          "1.1.0",
        );
        const promotionInput = {
          repoRoot,
          candidateDir: "promotion-candidate",
          asset: catalog.asset,
          proposedVersion: "1.1.0",
          sourcePaths: ["policy.json", "DECISION.md"],
          preparedAt: approvedAt,
          preparedByAlias: "fixture-owner",
          reproduction: "SYNTHETIC",
          syntheticRoot: reproduction.artifactRoot,
          scope: "REUSABLE",
        };
        await expect(
          dispatch(
            "promote",
            "shape_prepare_promotion",
            { ...promotionInput, syntheticRoot: undefined },
            preparePromotion,
          ),
        ).rejects.toThrow();
        await expect(
          dispatch(
            "promote",
            "shape_prepare_promotion",
            { ...promotionInput, scope: "CUSTOMER_SPECIFIC" },
            preparePromotion,
          ),
        ).rejects.toThrow();
        const promoted = await dispatch(
          "promote",
          "shape_prepare_promotion",
          promotionInput,
          preparePromotion,
        );
        expect(promoted.status).toBe("PREPARED_FOR_REVIEW");
        expect(promoted.files.map((file) => file.path)).toEqual([
          "DECISION.md",
          "policy.json",
        ]);
        const upstream = await dispatch(
          "check-upstream",
          "shape_check_upstream",
          {
            repoRoot,
            currentAssets: [
              {
                name: prepared.assetRef.split("@")[0],
                version: "1.1.0",
                status: "CURRENT",
              },
            ],
          },
          checkUpstream,
        );
        expect(upstream.entries).toHaveLength(1);
        if (mcp) expect(mcp.approvals()).toBeGreaterThan(2);
      } finally {
        await mcp?.client.close();
      }
    }, 30000);
  }

  it("does not advertise verified proof over stdio without installed gates", async () => {
    const mcp = await stdioClient(false);
    try {
      const tools = await mcp.client.listTools();
      expect(tools.tools.map((tool) => tool.name)).not.toContain(
        "shape_execute_verified_proof",
      );
    } finally {
      await mcp.client.close();
    }
  });

  it("refuses selection when the MCP client declines form approval", async () => {
    const { prepared, discovery } = await fixture();
    const mcp = await stdioClient();
    try {
      mcp.client.setRequestHandler(ElicitRequestSchema, async () => ({
        action: "decline",
      }));
      await expect(
        mcp.call("shape_approve_asset_selection", {
          discovery,
          selectedAssetRefs: prepared.selectedAssets.map(({ asset }) =>
            assetRef(asset),
          ),
          approvedByAlias: "fixture-owner",
          mode: "EXTEND",
        }),
      ).rejects.toThrow(/did not approve/);
    } finally {
      await mcp.client.close();
    }
  });
});
