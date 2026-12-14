import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";

import { Command } from "commander";
import {
  assertNoCredentials,
  assertWorkflowRequest,
  canonicalizeJson,
  runWorkflowOperation,
  workflowOperations,
  type WorkflowContext,
  type WorkflowOperation,
  type WorkflowOperationInputMap,
} from "@project-shape/core";

/** Trusted host modules bind service credentials and authority, never request JSON. */
export interface WorkflowAdapterModule {
  workflowContext?: WorkflowContext;
  createWorkflowContext?(
    operation: WorkflowOperation,
    input: WorkflowOperationInputMap[WorkflowOperation],
  ): WorkflowContext | Promise<WorkflowContext>;
}

export async function executeWorkflowCommand(
  operation: WorkflowOperation,
  input: WorkflowOperationInputMap[WorkflowOperation],
  context: WorkflowContext = {},
): Promise<string> {
  assertNoCredentials(input);
  const result = await runWorkflowOperation(operation, input, context);
  // Raw service observations contain private locators; the public discovery
  // interface returns the verified receipt rather than re-exporting a catalog.
  if (operation === "resolve-selection") {
    const { records: _records, ...receipt } = result as Awaited<
      ReturnType<typeof runWorkflowOperation<"resolve-selection">>
    >;
    return canonicalizeJson(receipt);
  }
  return canonicalizeJson(result);
}

export function registerWorkflowCommands(program: Command): void {
  const workflow = program
    .command("workflow")
    .description(
      "Compose existing SHAPE primitives with trusted Agent Registry and native-tool adapters.",
    );
  for (const descriptor of workflowOperations) {
    workflow
      .command(descriptor.operation)
      .description(descriptor.description)
      .argument(
        "<request-file>",
        "explicit workflow input JSON; no credentials",
      )
      .option(
        "--adapter-module <path>",
        "trusted host module exporting workflowContext or createWorkflowContext",
      )
      .option(
        "--connection <name-or-path>",
        "explicit configured workspace connection; cannot be combined with --adapter-module",
      )
      .option("--json", "emit canonical JSON")
      .action(
        async (
          requestFile: string,
          options: {
            adapterModule?: string;
            connection?: string;
            json?: boolean;
          },
        ) => {
          const input = JSON.parse(
            await readFile(requestFile, "utf8"),
          ) as WorkflowOperationInputMap[WorkflowOperation];
          assertNoCredentials(input);
          assertWorkflowRequest(descriptor.operation, input);
          let context: WorkflowContext = {};
          const adapterModule = options.adapterModule;
          if (adapterModule && options.connection)
            throw new Error(
              "Choose --connection OR --adapter-module, not both.",
            );
          if (
            !adapterModule &&
            (options.connection ||
              [
                "resolve-selection",
                "prepare-activation",
                "submit-contribution",
                "review-contribution",
                "approve-contribution",
              ].includes(descriptor.operation))
          ) {
            const setupPath = new URL(
              "../../../integrations/setup/config.mjs",
              import.meta.url,
            ).href;
            const setup = (await import(setupPath)) as {
              resolveConnection(options: {
                connection?: string;
              }): Promise<{ config: unknown }>;
            };
            const connection = await setup.resolveConnection(
              options.connection ? { connection: options.connection } : {},
            );
            const installed = (await import(
              new URL(
                "../../../integrations/aws/configured-connection.mjs",
                import.meta.url,
              ).href
            )) as {
              connectionAdapter(
                config: unknown,
              ): Promise<
                Required<Pick<WorkflowAdapterModule, "createWorkflowContext">>
              >;
            };
            const bound = await installed.connectionAdapter(connection.config);
            context = await bound.createWorkflowContext(
              descriptor.operation,
              input,
            );
          }
          if (adapterModule) {
            const installed = (await import(
              pathToFileURL(resolve(adapterModule)).href
            )) as WorkflowAdapterModule;
            if (installed.createWorkflowContext) {
              context = await installed.createWorkflowContext(
                descriptor.operation,
                input,
              );
            } else if (installed.workflowContext) {
              context = installed.workflowContext;
            } else {
              throw new TypeError(
                "The installed module must export workflowContext or createWorkflowContext.",
              );
            }
          }
          const serialized = await executeWorkflowCommand(
            descriptor.operation,
            input,
            {
              ...context,
              // A request or installed adapter cannot silently approve publication.
              requestApproval: async ({ label, preview, digest }) => {
                if (!process.stdin.isTTY || !process.stderr.isTTY)
                  throw new Error(
                    "Publication requires an interactive terminal approval.",
                  );
                process.stderr.write(
                  `${label}\n${JSON.stringify(preview, null, 2)}\nPreview digest: ${digest}\n`,
                );
                const terminal = createInterface({
                  input: process.stdin,
                  output: process.stderr,
                });
                try {
                  return (
                    (await terminal.question("Type APPROVE to continue: ")) ===
                    "APPROVE"
                  );
                } finally {
                  terminal.close();
                }
              },
            },
          );
          process.stdout.write(
            options.json
              ? `${serialized}\n`
              : `${JSON.stringify(JSON.parse(serialized), null, 2)}\n`,
          );
        },
      );
  }
}
