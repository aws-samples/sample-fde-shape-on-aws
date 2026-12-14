import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";

import {
  executeApprovePlanCommand,
  executeApproveSelectionCommand,
  executeApplyCommand,
  executePlanCommand,
} from "../../packages/cli/dist/adapters.js";
import { createShapeCli } from "../../packages/cli/dist/index.js";
import {
  approveBuilderSelection,
  assetRef,
  canonicalizeJson,
  createBuilderDiscoveryReceipt,
  formatRegistryDescription,
  type PlanActivationOptions,
  type ShapeAsset,
} from "../../packages/core/dist/index.js";
import {
  executeApproveSelectionTool,
  executePlanTool,
  executeVerifyRegistryCandidatesTool,
} from "../../packages/mcp-server/dist/adapters.js";
import { createShapeMcpServer } from "../../packages/mcp-server/dist/index.js";
import {
  applyInputSchema,
  planInputSchema,
} from "../../packages/mcp-server/dist/schemas.js";

async function readExample<T>(name: string): Promise<T> {
  return JSON.parse(
    await readFile(
      resolve("contracts", "examples", "valid", `${name}.json`),
      "utf8",
    ),
  ) as T;
}

async function planInput(): Promise<PlanActivationOptions> {
  const root = await mkdtemp(join(tmpdir(), "shape-adapter-"));
  const repoRoot = join(root, "customer");
  const blueprintRoot = join(root, "blueprint");
  const skillRoot = join(root, "skill");
  await mkdir(repoRoot, { recursive: true });
  await mkdir(blueprintRoot, { recursive: true });
  await mkdir(join(skillRoot, "skills", "document-review"), {
    recursive: true,
  });
  await writeFile(
    join(skillRoot, "skills", "document-review", "SKILL.md"),
    "# Document review\n",
  );

  const blueprint = await readExample<ShapeAsset>("asset");
  const skill = structuredClone(blueprint);
  skill.kind = "SKILL";
  skill.recordType = "SKILL";
  skill.name = "document-review";
  skill.displayName = "Document Review";
  skill.source = {
    ...skill.source,
    uri: "https://artifacts.example.org/document-review/releases/1.0.0",
    digest:
      "sha256:2222222222222222222222222222222222222222222222222222222222222222",
  };
  const recipe =
    await readExample<PlanActivationOptions["recipe"]>("activation-recipe");
  const baseline =
    await readExample<PlanActivationOptions["baseline"]>("customer-baseline");
  return {
    repoRoot,
    baseline,
    selectedAssets: [
      {
        asset: blueprint,
        artifactRoot: blueprintRoot,
        explicitlySelected: true,
      },
      {
        asset: skill,
        artifactRoot: skillRoot,
        explicitlySelected: true,
      },
    ],
    recipe,
    mode: "EXTEND",
    inputs: { "runtime-alias": "primary-runtime" },
  };
}

describe("CLI and MCP adapters", () => {
  it("returns byte-identical canonical plan JSON for identical input", async () => {
    const input = await planInput();
    const cli = await executePlanCommand(input);
    const mcp = await executePlanTool(input);
    expect(cli).toBe(mcp);
    expect(cli).toBe(canonicalizeJson(JSON.parse(cli) as unknown));
  });

  it("registers the coding-agent journey tools and the steering resource", () => {
    const server = createShapeMcpServer() as unknown as {
      _registeredTools: Record<string, unknown>;
      _registeredResources: Record<string, unknown>;
    };
    expect(Object.keys(server._registeredTools).sort()).toEqual([
      "shape_apply_activation",
      "shape_approve_activation_plan",
      "shape_approve_asset_selection",
      "shape_check_upstream",
      "shape_inspect_customer",
      "shape_plan_activation",
      "shape_prepare_promotion",
      "shape_record_adaptation",
      "shape_record_proof",
      "shape_verify_registry_candidates",
      "shape_workflow_activate",
      "shape_workflow_approve_contribution",
      "shape_workflow_inspect_activation",
      "shape_workflow_prepare_activation",
      "shape_workflow_prepare_contribution",
      "shape_workflow_resolve_selection",
      "shape_workflow_review_contribution",
      "shape_workflow_submit_contribution",
      "shape_workflow_verify",
    ]);
    expect(Object.keys(server._registeredResources)).toEqual([
      "shape://steering/partner-fde-harness",
    ]);
  });

  it("returns byte-identical discovery and approval receipts through MCP adapters", () => {
    const discoveryInput = {
      intent: {
        schemaVersion: "shape.builder-intent.v1" as const,
        requestDigest:
          "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        useCaseAlias: "invoice-exception-resolution",
        businessOutcome:
          "Resolve supplier invoice exceptions under customer controls.",
        requiredCapabilities: ["invoice-triage"],
        targetPlatforms: ["amazon-bedrock-agentcore"],
        constraints: ["customer-data-remains-local"],
      },
      candidates: [
        {
          assetRef: "skill.invoice-triage@1.0.0",
          artifactDigest:
            "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
          kind: "SKILL" as const,
          recordType: "SKILL" as const,
          status: "APPROVED" as const,
          displayName: "Invoice Triage",
          description: "Applies domain-specific invoice triage.",
          matchedOn: ["invoice-triage"],
          prerequisites: ["invoice-read"],
          knownLimitations: ["Customer rules remain authoritative."],
        },
      ],
    };
    const discovery = createBuilderDiscoveryReceipt(discoveryInput);
    const approvalInput = {
      discovery,
      selectedAssetRefs: ["skill.invoice-triage@1.0.0"],
      approvedByAlias: "partner-fde",
      approvedAt: "2026-09-28T18:00:00Z",
      mode: "EXTEND" as const,
      approvalMechanism: "MCP_FORM_ELICITATION" as const,
    };
    expect(executeApproveSelectionTool(approvalInput)).toBe(
      canonicalizeJson(approveBuilderSelection(approvalInput)),
    );
  });

  it("verifies a normalized exact Registry MCP record and binds its digest", () => {
    const artifactDigest =
      "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
    const intent = {
      schemaVersion: "shape.builder-intent.v1" as const,
      requestDigest:
        "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      useCaseAlias: "invoice-exception-resolution",
      businessOutcome:
        "Resolve supplier invoice exceptions under customer controls.",
      requiredCapabilities: ["invoice-triage"],
      targetPlatforms: ["amazon-bedrock-agentcore"],
      constraints: ["customer-data-remains-local"],
    };
    const output = JSON.parse(
      executeVerifyRegistryCandidatesTool({
        intent,
        candidates: [
          {
            assetRef: "skill.invoice-triage@1.0.0",
            matchedOn: ["invoice-triage"],
            record: {
              recordId: "record-skill",
              name: "shape.skill.invoice-triage",
              recordType: "SKILL",
              recordVersion: "1.0.0",
              status: "APPROVED",
              displayName: "Invoice Triage",
              description: formatRegistryDescription({
                description: "Applies domain-specific invoice triage.",
                applicability: {
                  useCaseFamilies: [],
                  businessTasks: [],
                  compatibleTargets: [],
                  prerequisites: ["invoice-read"],
                  incompatibleWhen: [],
                },
                proof: {
                  enforcement: "DOCUMENTED",
                  knownLimitations: ["Customer rules remain authoritative."],
                },
                source: {
                  uri: "s3://shape-test-artifacts/skill/bundle.json?versionId=test-version",
                  immutableRef: "versionId:test-version",
                  digest: artifactDigest,
                  license: "MIT-0",
                  provenance: "ORIGINAL",
                },
              }),
              descriptors: {
                agentSkillsDefinition: { data: "{}" },
              },
            },
          },
        ],
      }),
    );
    expect(output.candidates[0].artifactDigest).toBe(artifactDigest);
    expect(output.registryEvidenceDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(output.rawRegistryResponseStored).toBe(false);
  });

  it("obtains both approvals through MCP form elicitation", async () => {
    const input = await planInput();
    const plan = JSON.parse(await executePlanTool(input)) as Awaited<
      ReturnType<
        typeof import("../../packages/core/dist/index.js").planActivation
      >
    >;
    const requestDigest =
      "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const discovery = createBuilderDiscoveryReceipt({
      intent: {
        schemaVersion: "shape.builder-intent.v1",
        requestDigest,
        useCaseAlias: "document-review",
        businessOutcome: "Review customer documents under existing controls.",
        requiredCapabilities: ["document-review"],
        targetPlatforms: ["amazon-bedrock-agentcore"],
        constraints: ["customer-data-remains-local"],
      },
      candidates: input.selectedAssets.map((entry) => ({
        assetRef: assetRef(entry.asset),
        artifactDigest: entry.asset.source.digest,
        kind: entry.asset.kind,
        recordType: entry.asset.recordType,
        status: "APPROVED" as const,
        displayName: entry.asset.displayName,
        description: entry.asset.description,
        matchedOn: ["document-review"],
        prerequisites: entry.asset.applicability.prerequisites,
        knownLimitations: entry.asset.proof.knownLimitations,
      })),
    });

    const server = createShapeMcpServer({
      now: () => new Date("2026-09-28T18:00:00Z"),
      authorizedRepositoryRoot: input.repoRoot,
    });
    const client = new Client(
      { name: "shape-test-client", version: "1.0.0" },
      { capabilities: { elicitation: { form: {} } } },
    );
    client.setRequestHandler(ElicitRequestSchema, async () => ({
      action: "accept",
      content: { approve: true },
    }));
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const emptyResult = await client.callTool({
        name: "shape_verify_registry_candidates",
        arguments: {
          intent: {
            schemaVersion: "shape.builder-intent.v1",
            requestDigest,
            useCaseAlias: "document-review",
            businessOutcome:
              "Review customer documents under existing controls.",
            requiredCapabilities: ["document-review"],
            targetPlatforms: ["amazon-bedrock-agentcore"],
            constraints: ["customer-data-remains-local"],
          },
          candidates: [],
        },
      });
      expect(emptyResult.isError).toBe(true);

      const selectionResult = await client.callTool({
        name: "shape_approve_asset_selection",
        arguments: {
          discovery,
          selectedAssetRefs: plan.assetRefs,
          approvedByAlias: "partner-fde",
          mode: "EXTEND",
        },
      });
      const selectionContent = selectionResult.content as Array<{
        type: string;
        text?: string;
      }>;
      const selectionText = selectionContent.find(
        (entry) => entry.type === "text",
      );
      expect(selectionText?.type).toBe("text");
      const selectionApproval = JSON.parse(
        selectionText?.type === "text" ? (selectionText.text ?? "") : "",
      );
      expect(selectionApproval.humanApproved).toBe(true);
      expect(selectionApproval.approvalMechanism).toBe("MCP_FORM_ELICITATION");

      const planResult = await client.callTool({
        name: "shape_approve_activation_plan",
        arguments: {
          selectionApproval,
          plan,
          approvedByAlias: "partner-fde",
        },
      });
      const planContent = planResult.content as Array<{
        type: string;
        text?: string;
      }>;
      const planText = planContent.find((entry) => entry.type === "text");
      expect(planText?.type).toBe("text");
      const planApproval = JSON.parse(
        planText?.type === "text" ? (planText.text ?? "") : "",
      );
      expect(planApproval.humanApproved).toBe(true);
      expect(planApproval.planId).toBe(plan.planId);
      expect(planApproval.selectionId).toBe(selectionApproval.selectionId);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("exposes Codex-compatible builder approval commands", async () => {
    const program = createShapeCli();
    const builder = program.commands.find(
      (command) => command.name() === "builder",
    );
    expect(builder?.commands.map((command) => command.name()).sort()).toEqual([
      "approve-plan",
      "approve-selection",
    ]);

    const input = await planInput();
    const plan = JSON.parse(await executePlanTool(input)) as Awaited<
      ReturnType<
        typeof import("../../packages/core/dist/index.js").planActivation
      >
    >;
    const discovery = createBuilderDiscoveryReceipt({
      intent: {
        schemaVersion: "shape.builder-intent.v1",
        requestDigest:
          "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        useCaseAlias: "document-review",
        businessOutcome: "Review customer documents under existing controls.",
        requiredCapabilities: ["document-review"],
        targetPlatforms: ["amazon-bedrock-agentcore"],
        constraints: ["customer-data-remains-local"],
      },
      candidates: input.selectedAssets.map((entry) => ({
        assetRef: assetRef(entry.asset),
        artifactDigest: entry.asset.source.digest,
        kind: entry.asset.kind,
        recordType: entry.asset.recordType,
        status: "APPROVED" as const,
        displayName: entry.asset.displayName,
        description: entry.asset.description,
        matchedOn: ["document-review"],
        prerequisites: entry.asset.applicability.prerequisites,
        knownLimitations: entry.asset.proof.knownLimitations,
      })),
    });
    const selection = JSON.parse(
      executeApproveSelectionCommand({
        discovery,
        selectedAssetRefs: plan.assetRefs,
        approvedByAlias: "partner-fde",
        approvedAt: "2026-09-28T18:00:00Z",
        mode: "EXTEND",
      }),
    );
    expect(selection.approvalMechanism).toBe("CODING_AGENT_CONFIRMATION");
    const planApproval = JSON.parse(
      executeApprovePlanCommand({
        approval: selection,
        plan,
        approvedByAlias: "partner-fde",
        approvedAt: "2026-09-28T18:01:00Z",
      }),
    );
    expect(planApproval.approvalMechanism).toBe("CODING_AGENT_CONFIRMATION");
    expect(planApproval.planId).toBe(plan.planId);
  });

  it("rejects undeclared edge fields rather than accepting hidden behavior", async () => {
    const input = await planInput();
    const result = planInputSchema.safeParse({
      ...input,
      deploymentCommand: "not-allowed",
    });
    expect(result.success).toBe(false);
  });

  it("keeps force out of MCP and rejects unattended CLI force", async () => {
    const input = await planInput();
    const plan = JSON.parse(await executePlanCommand(input)) as Awaited<
      ReturnType<
        typeof import("../../packages/core/dist/index.js").planActivation
      >
    >;
    const applyInput = {
      repoRoot: input.repoRoot,
      plan,
      recipe: input.recipe,
      selectedAssets: input.selectedAssets,
      confirm: true as const,
      activatedAt: "2026-09-21T18:00:00Z",
      actorAlias: "partner-fde",
    };
    expect(
      applyInputSchema.safeParse({
        ...applyInput,
        force: {
          interactive: true,
          reason: "This must not be accepted through MCP.",
        },
      }).success,
    ).toBe(false);
    await expect(
      executeApplyCommand(applyInput, {
        forceReason: "Operator reviewed the digest mismatch.",
        interactiveTerminal: false,
      }),
    ).rejects.toThrow(/interactive terminal/);
    await expect(
      executeApplyCommand({
        ...applyInput,
        force: {
          interactive: true,
          reason: "Request files cannot enable this behavior.",
        },
      } as Parameters<typeof executeApplyCommand>[0]),
    ).rejects.toThrow(/cannot set force/);
  });
});
