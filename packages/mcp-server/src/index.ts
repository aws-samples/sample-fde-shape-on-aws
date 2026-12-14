import { pathToFileURL } from "node:url";
import { existsSync, realpathSync } from "node:fs";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  canonicalizeJson,
  executeVerifiedProof,
  recordAdaptation,
  GateRegistry,
  SHAPE_VERSION,
  approveBuilderPlan,
  assertApprovedBuilderPlan,
  assertApprovedBuilderSelection,
} from "@project-shape/core";

import {
  executeApprovePlanTool,
  executeApproveSelectionTool,
  executeApplyTool,
  executeCheckUpstreamTool,
  executeInspectTool,
  executePlanTool,
  executePromoteTool,
  executeProofTool,
  executeVerifyRegistryCandidatesTool,
} from "./adapters.js";
import {
  adaptationInputSchema,
  verifiedProofInputSchema,
  approvePlanInputSchema,
  approveSelectionInputSchema,
  applyInputSchema,
  checkUpstreamInputSchema,
  inspectInputSchema,
  planInputSchema,
  promoteInputSchema,
  proofInputSchema,
  verifyRegistryCandidatesInputSchema,
} from "./schemas.js";
import {
  registerWorkflowTools,
  type ShapeWorkflowMcpOptions,
} from "./workflows.js";
import { confirmMcpOperation, createRepositoryAuthorizer } from "./security.js";

export * from "./adapters.js";

const STEERING_URI = "shape://steering/partner-fde-harness";
const STEERING_TEXT = `# Partner FDE Harness Steering

1. Inspect only customer-authorized repository surfaces.
2. Discover reusable assets through the partner Agent Registry.
3. Require human selection of exact asset versions.
4. Verify artifact digests before activation.
5. Reuse the customer's existing foundation and stage every conflict.
6. Keep customer source, prompts, traces, endpoints, and evaluations local.
7. Use native customer tooling for deployment and evaluation.
8. Record activation separately from proof.
9. Prepare reusable improvements only from synthetic or partner-owned reproduction.
10. Publish only through an explicit authorized action.

## Maintained workflow sequence

- Use Agent Registry's own search tool for problem-led discovery. Do not invent offered refs.
- Use shape_workflow_resolve_selection for a chosen offered root and exact dependencies. This does not approve or fetch.
- Obtain exact human selection with shape_approve_asset_selection.
- Use shape_workflow_prepare_activation to verify bytes, inspect the authorized baseline and calculate a dry-run plan.
- Review the full plan and record exact approval with shape_approve_activation_plan.
- Use shape_workflow_activate to apply that plan after the client obtains explicit confirmation. Inspect actual files and rationale with shape_workflow_inspect_activation.
- Use shape_workflow_verify only with installed trusted native gates. Installation or a client-written PASS is not proof.
- Use shape_workflow_prepare_contribution only for explicitly permitted partner-owned or separately reproduced material.
- Use shape_workflow_submit_contribution, shape_workflow_review_contribution and shape_workflow_approve_contribution only through separately installed partner authority. Agent Registry controls the actual state.
- Stop on missing adapters, denied access, changed digests, unsupported human elicitation or failed native proof. Do not fall back to a cached catalog, fabricated approval or old PASS.
`;

function textResult(text: string) {
  return {
    content: [{ type: "text" as const, text }],
  };
}

export interface ShapeMcpServerOptions extends ShapeWorkflowMcpOptions {
  now?: () => Date;
  gateRegistry?: GateRegistry;
  /** Context-bound reference adapters register the same maintained stages themselves. */
  includeWorkflowTools?: boolean;
}

export function createShapeMcpServer(
  options: ShapeMcpServerOptions = {},
): McpServer {
  const server = new McpServer({
    name: "project-shape",
    version: SHAPE_VERSION,
  });
  const authorizedRepositoryRoot =
    options.authorizedRepositoryRoot ?? process.cwd();
  const authorizeRepository = createRepositoryAuthorizer(
    authorizedRepositoryRoot,
  );
  if (options.includeWorkflowTools !== false)
    registerWorkflowTools(server, {
      ...options,
      authorizedRepositoryRoot,
      workflowContext: {
        ...options.workflowContext,
        ...(options.gateRegistry ? { gateRegistry: options.gateRegistry } : {}),
      },
    });

  server.registerTool(
    "shape_record_adaptation",
    {
      title: "Record approved source adaptation",
      description:
        "Record exact base and adapted digests with the operator's explicit approval and rationale. This does not grant publication rights or establish passing validation.",
      inputSchema: adaptationInputSchema,
    },
    async (input) => {
      await authorizeRepository(input.repoRoot);
      await confirmMcpOperation(
        server,
        "RECORD_EXACT_SOURCE_ADAPTATION",
        input,
      );
      const { resolveStagedConflicts, ...required } = input;
      return textResult(
        canonicalizeJson(
          await recordAdaptation({
            ...required,
            ...(resolveStagedConflicts ? { resolveStagedConflicts } : {}),
          }),
        ),
      );
    },
  );
  if (options.gateRegistry) {
    const registry = options.gateRegistry;
    server.registerTool(
      "shape_execute_verified_proof",
      {
        title: "Execute verified gates",
        description:
          "Execute server-installed trusted gate adapters against the exact activation and record v2 proof. Client-supplied PASS values are not accepted.",
        inputSchema: verifiedProofInputSchema,
      },
      async (input) => {
        await authorizeRepository(input.repoRoot);
        await confirmMcpOperation(
          server,
          "EXECUTE_INSTALLED_PROOF_GATES",
          input,
        );
        const { overlayPaths, adaptationRef, ...required } = input;
        return textResult(
          canonicalizeJson(
            await executeVerifiedProof(
              {
                ...required,
                ...(overlayPaths ? { overlayPaths } : {}),
                ...(adaptationRef ? { adaptationRef } : {}),
              },
              registry,
            ),
          ),
        );
      },
    );
  }

  server.registerTool(
    "shape_verify_registry_candidates",
    {
      title: "Verify Registry candidates",
      description:
        "Validate exact approved records returned by the signed Agent Registry MCP search, bind their immutable artifact digests into a sanitized receipt, and discard raw Registry content. This tool does not select or fetch assets.",
      inputSchema: verifyRegistryCandidatesInputSchema,
    },
    async (input) =>
      textResult(
        executeVerifyRegistryCandidatesTool(
          input as Parameters<typeof executeVerifyRegistryCandidatesTool>[0],
        ),
      ),
  );
  server.registerTool(
    "shape_approve_asset_selection",
    {
      title: "Approve exact asset selection",
      description:
        "Ask the connected MCP client to obtain the FDE's explicit approval of exact Registry candidates. This tool does not fetch or activate assets.",
      inputSchema: approveSelectionInputSchema,
    },
    async (input) => {
      const request = input as {
        discovery: Parameters<
          typeof executeApproveSelectionTool
        >[0]["discovery"];
        selectedAssetRefs: string[];
        approvedByAlias: string;
        mode: Parameters<typeof executeApproveSelectionTool>[0]["mode"];
      };
      const elicitation = await server.server.elicitInput({
        mode: "form",
        message: `Approve these exact SHAPE asset versions for selection: ${request.selectedAssetRefs.join(", ")}`,
        requestedSchema: {
          type: "object",
          properties: {
            approve: {
              type: "boolean",
              title: "Approve exact selection",
              description:
                "Confirm that you reviewed these exact versions and want SHAPE to prepare an activation plan.",
              default: false,
            },
          },
          required: ["approve"],
        },
      });
      if (
        elicitation.action !== "accept" ||
        elicitation.content?.approve !== true
      ) {
        throw new Error("The FDE did not approve the exact asset selection.");
      }
      return textResult(
        executeApproveSelectionTool({
          ...request,
          approvedAt: (options.now ?? (() => new Date()))().toISOString(),
          approvalMechanism: "MCP_FORM_ELICITATION",
        }),
      );
    },
  );
  server.registerTool(
    "shape_approve_activation_plan",
    {
      title: "Approve activation plan",
      description:
        "Ask the connected MCP client to obtain the FDE's approval of one exact deterministic activation plan. This tool does not apply the plan.",
      inputSchema: approvePlanInputSchema,
    },
    async (input) => {
      const request = input as {
        selectionApproval: Parameters<
          typeof executeApprovePlanTool
        >[0]["approval"];
        plan: Parameters<typeof executeApprovePlanTool>[0]["plan"];
        approvedByAlias: string;
      };
      const elicitation = await server.server.elicitInput({
        mode: "form",
        message: `Approve SHAPE activation plan ${request.plan.planId}. Review staged conflicts and unresolved items before accepting.`,
        requestedSchema: {
          type: "object",
          properties: {
            approve: {
              type: "boolean",
              title: "Approve exact activation plan",
              description:
                "Confirm that SHAPE may apply this exact plan without overwriting customer files.",
              default: false,
            },
          },
          required: ["approve"],
        },
      });
      if (
        elicitation.action !== "accept" ||
        elicitation.content?.approve !== true
      ) {
        throw new Error("The FDE did not approve the activation plan.");
      }
      return textResult(
        executeApprovePlanTool({
          approval: request.selectionApproval,
          plan: request.plan,
          approvedByAlias: request.approvedByAlias,
          approvedAt: (options.now ?? (() => new Date()))().toISOString(),
          approvalMechanism: "MCP_FORM_ELICITATION",
        }),
      );
    },
  );
  server.registerTool(
    "shape_inspect_customer",
    {
      title: "Inspect customer baseline",
      description:
        "Inspect only explicitly allowlisted customer repository paths and return a bounded baseline.",
      inputSchema: inspectInputSchema,
    },
    async (input) => {
      await authorizeRepository(input.repoRoot);
      return textResult(
        executeInspectTool(input as Parameters<typeof executeInspectTool>[0]),
      );
    },
  );
  server.registerTool(
    "shape_plan_activation",
    {
      title: "Plan asset activation",
      description:
        "Produce a deterministic, dry-run activation plan from human-selected assets.",
      inputSchema: planInputSchema,
    },
    async (input) => {
      await authorizeRepository(input.repoRoot);
      return textResult(
        await executePlanTool(input as Parameters<typeof executePlanTool>[0]),
      );
    },
  );
  server.registerTool(
    "shape_apply_activation",
    {
      title: "Apply asset activation",
      description:
        "Ask for fresh MCP form confirmation of the exact workspace, plan and assets, then apply without overwriting customer files. Supplied receipt hashes are not human authorization.",
      inputSchema: applyInputSchema,
    },
    async (input) => {
      const request = structuredClone(input) as Parameters<
        typeof executeApplyTool
      >[0];
      await authorizeRepository(request.repoRoot);
      assertApprovedBuilderSelection(
        request.discovery,
        request.selectionApproval,
      );
      assertApprovedBuilderPlan(
        request.selectionApproval,
        request.plan,
        request.planApproval,
      );
      await confirmMcpOperation(server, "APPLY_EXACT_ACTIVATION_PLAN", {
        repoRoot: request.repoRoot,
        plan: request.plan,
        assets: request.selectedAssets.map(({ asset, artifactRoot }) => ({
          name: asset.name,
          version: asset.version,
          digest: asset.source.digest,
          artifactRoot,
        })),
      });
      const approvedAt = (options.now ?? (() => new Date()))().toISOString();
      return textResult(
        await executeApplyTool({
          ...request,
          planApproval: approveBuilderPlan({
            approval: request.selectionApproval,
            plan: request.plan,
            approvedByAlias: request.actorAlias,
            approvedAt,
            approvalMechanism: "MCP_FORM_ELICITATION",
          }),
          activatedAt: approvedAt,
        }),
      );
    },
  );
  server.registerTool(
    "shape_record_proof",
    {
      title: "Record proof",
      description:
        "Record a minimal customer-safe attestation from explicit evaluation evidence.",
      inputSchema: proofInputSchema,
    },
    async (input) => {
      await authorizeRepository(input.repoRoot);
      await confirmMcpOperation(
        server,
        "RECORD_OPERATOR_ATTESTED_PROOF",
        input,
      );
      return textResult(
        await executeProofTool(input as Parameters<typeof executeProofTool>[0]),
      );
    },
  );
  server.registerTool(
    "shape_prepare_promotion",
    {
      title: "Prepare promotion candidate",
      description:
        "Prepare a sanitized reusable-asset candidate for authorized review; never publish it.",
      inputSchema: promoteInputSchema,
    },
    async (input) => {
      await authorizeRepository(input.repoRoot);
      await confirmMcpOperation(
        server,
        "PREPARE_SCOPED_PROMOTION_CANDIDATE",
        input,
      );
      return textResult(
        await executePromoteTool(
          input as Parameters<typeof executePromoteTool>[0],
        ),
      );
    },
  );
  server.registerTool(
    "shape_check_upstream",
    {
      title: "Check upstream asset state",
      description:
        "Compare the local activation manifest with supplied current catalog facts without writing changes.",
      inputSchema: checkUpstreamInputSchema,
    },
    async (input) => {
      await authorizeRepository(input.repoRoot);
      return textResult(
        await executeCheckUpstreamTool(
          input as Parameters<typeof executeCheckUpstreamTool>[0],
        ),
      );
    },
  );

  server.registerResource(
    "partner-fde-harness-steering",
    STEERING_URI,
    {
      title: "Partner FDE Harness Steering",
      description:
        "Product guidance for safe discovery, activation, proof, and promotion.",
      mimeType: "text/markdown",
    },
    async () => ({
      contents: [
        {
          uri: STEERING_URI,
          mimeType: "text/markdown",
          text: STEERING_TEXT,
        },
      ],
    }),
  );

  return server;
}

export async function runShapeMcpServer(): Promise<void> {
  const modulePath = process.env["SHAPE_GATE_ADAPTER_MODULE"];
  let gateRegistry: GateRegistry | undefined;
  if (modulePath) {
    const { resolve } = await import("node:path");
    const installed = (await import(
      pathToFileURL(resolve(modulePath)).href
    )) as { gateRegistry?: unknown };
    if (!(installed.gateRegistry instanceof GateRegistry))
      throw new Error(
        "The explicitly installed adapter module must export gateRegistry.",
      );
    gateRegistry = installed.gateRegistry;
  }
  const workflowModulePath = process.env["SHAPE_WORKFLOW_ADAPTER_MODULE"];
  let workflowOptions: ShapeWorkflowMcpOptions = {};
  if (workflowModulePath) {
    const { resolve } = await import("node:path");
    const installed = (await import(
      pathToFileURL(resolve(workflowModulePath)).href
    )) as ShapeWorkflowMcpOptions;
    if (
      !installed.workflowContext &&
      typeof installed.createWorkflowContext !== "function"
    )
      throw new Error(
        "The explicitly installed workflow module must export workflowContext or createWorkflowContext.",
      );
    workflowOptions = {
      ...(installed.authorizedRepositoryRoot
        ? { authorizedRepositoryRoot: installed.authorizedRepositoryRoot }
        : {}),
      ...(installed.workflowContext
        ? { workflowContext: installed.workflowContext }
        : {}),
      ...(installed.createWorkflowContext
        ? { createWorkflowContext: installed.createWorkflowContext }
        : {}),
    };
  }
  await createShapeMcpServer({
    ...workflowOptions,
    authorizedRepositoryRoot:
      workflowOptions.authorizedRepositoryRoot ??
      process.env["SHAPE_REPOSITORY_ROOT"] ??
      process.cwd(),
    ...(gateRegistry ? { gateRegistry } : {}),
  }).connect(new StdioServerTransport());
}

const entryPoint = process.argv[1];
if (
  entryPoint !== undefined &&
  existsSync(entryPoint) &&
  import.meta.url === pathToFileURL(realpathSync(entryPoint)).href
) {
  await runShapeMcpServer();
}
