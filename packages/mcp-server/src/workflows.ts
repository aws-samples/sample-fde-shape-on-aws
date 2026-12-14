import { resolve } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  approveBuilderPlan,
  assertNoCredentials,
  assertWorkflowRequest,
  canonicalizeJson,
  resolveInsideWithoutSymlinks,
  runWorkflowOperation,
  workflowOperations,
  type WorkflowContext,
  type WorkflowOperation,
  type WorkflowOperationInputMap,
} from "@project-shape/core";

import { workflowInputSchemas } from "./workflow-schemas.js";
import { createRepositoryAuthorizer } from "./security.js";

export interface ShapeWorkflowMcpOptions {
  /** Host-owned canonical workspace restriction, shared by all MCP tools. */
  authorizedRepositoryRoot?: string;
  workflowContext?: WorkflowContext;
  createWorkflowContext?(
    operation: WorkflowOperation,
    input: WorkflowOperationInputMap[WorkflowOperation],
  ): WorkflowContext | Promise<WorkflowContext>;
  now?: () => Date;
}

export function registerWorkflowTools(
  server: McpServer,
  options: ShapeWorkflowMcpOptions = {},
): void {
  const authorizeRepository = createRepositoryAuthorizer(
    options.authorizedRepositoryRoot ?? process.cwd(),
  );
  const approve = async ({
    label,
    preview,
    digest,
  }: {
    label: string;
    preview: unknown;
    digest: string;
  }): Promise<boolean> => {
    const response = await server.server.elicitInput({
      mode: "form",
      message: `${label}\n${JSON.stringify(preview, null, 2)}\nExact preview: ${digest}`,
      requestedSchema: {
        type: "object",
        properties: {
          approve: {
            type: "boolean",
            title: "Approve this exact operation",
            description:
              "Approve only after reviewing the exact versions, scope and proposed effects.",
            default: false,
          },
        },
        required: ["approve"],
      },
    });
    return response.action === "accept" && response.content?.approve === true;
  };

  for (const descriptor of workflowOperations) {
    const readOnly = [
      "resolve-selection",
      "inspect-activation",
      "review-contribution",
    ].includes(descriptor.operation);
    server.registerTool(
      descriptor.name,
      {
        title: `SHAPE workflow: ${descriptor.operation}`,
        description: descriptor.description,
        inputSchema: workflowInputSchemas[descriptor.operation],
        annotations: {
          readOnlyHint: readOnly,
          destructiveHint: false,
          openWorldHint: [
            "resolve-selection",
            "prepare-activation",
            "verify",
            "submit-contribution",
            "review-contribution",
            "approve-contribution",
          ].includes(descriptor.operation),
        },
      },
      async (request: unknown) => {
        let input = structuredClone(
          request,
        ) as WorkflowOperationInputMap[WorkflowOperation];
        assertNoCredentials(input);
        assertWorkflowRequest(descriptor.operation, input);
        if ("repoRoot" in input) await authorizeRepository(input.repoRoot);
        if (descriptor.operation === "prepare-activation") {
          const prepare =
            input as WorkflowOperationInputMap["prepare-activation"];
          await resolveInsideWithoutSymlinks(
            prepare.repoRoot,
            resolve(prepare.artifactsRoot),
            { allowMissing: true },
          );
        }
        const installed = {
          ...options.workflowContext,
          ...(options.createWorkflowContext
            ? await options.createWorkflowContext(
                descriptor.operation,
                structuredClone(input),
              )
            : {}),
        };
        if (descriptor.operation === "prepare-activation") {
          const prepare =
            input as WorkflowOperationInputMap["prepare-activation"];
          if (
            !(await approve({
              label: "FETCH_EXACT_APPROVED_ASSETS_AND_PREPARE_PLAN",
              preview: {
                selectedAssetRefs: prepare.selectionApproval.selectedAssetRefs,
                mode: prepare.mode,
                repoRoot: prepare.repoRoot,
                artifactsRoot: prepare.artifactsRoot,
                allowlist: prepare.inspection.allowlist,
                customerFilesChanged: false,
              },
              digest: prepare.selectionApproval.selectionId,
            }))
          )
            throw new Error(
              "The FDE did not approve preparation of the exact selection.",
            );
        }
        if (descriptor.operation === "activate") {
          const activation = input as WorkflowOperationInputMap["activate"];
          if (
            !(await approve({
              label: "APPLY_EXACT_ACTIVATION_PLAN",
              preview: activation.plan,
              digest: activation.plan.planId,
            }))
          )
            throw new Error("The FDE did not approve this activation plan.");
          const approvedAt = (
            options.now ?? (() => new Date())
          )().toISOString();
          input = {
            ...activation,
            planApproval: approveBuilderPlan({
              approval: activation.selectionApproval,
              plan: activation.plan,
              approvedByAlias: activation.actorAlias,
              approvedAt,
              approvalMechanism: "MCP_FORM_ELICITATION",
            }),
            activatedAt: approvedAt,
          };
        }
        const result = await runWorkflowOperation(descriptor.operation, input, {
          ...installed,
          requestApproval: approve,
        });
        const publicResult =
          descriptor.operation === "resolve-selection"
            ? (({ records: _records, ...receipt }) => receipt)(
                result as Awaited<
                  ReturnType<typeof runWorkflowOperation<"resolve-selection">>
                >,
              )
            : result;
        return {
          content: [
            { type: "text" as const, text: canonicalizeJson(publicResult) },
          ],
        };
      },
    );
  }
}
