#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

import { Command } from "commander";
import {
  assertNoCredentials,
  bindPortfolioAsset,
  preparePortfolio,
  serializeRegistryRecord,
  canonicalizeJson,
  executeVerifiedProof,
  GateRegistry,
  SHAPE_VERSION,
} from "@project-shape/core";

import {
  executeApprovePlanCommand,
  executeApproveSelectionCommand,
  executeApplyCommand,
  executeAssetValidateCommand,
  executeCheckUpstreamCommand,
  executeInspectCommand,
  executePlanCommand,
  executePromoteCommand,
  executeProofCommand,
  executeAdaptCommand,
  executeRecoverCommand,
} from "./adapters.js";
import { registerWorkflowCommands } from "./workflows.js";
import { registerSetupCommands } from "./setup.js";

export * from "./adapters.js";
export { executeWorkflowCommand } from "./workflows.js";

type CommandExecutor = (input: never) => string | Promise<string>;

async function readJsonFile(path: string): Promise<unknown> {
  const value = JSON.parse(await readFile(path, "utf8")) as unknown;
  assertNoCredentials(value);
  return value;
}

function render(serialized: string, json: boolean): string {
  if (json) return `${serialized}\n`;
  return `${JSON.stringify(JSON.parse(serialized) as unknown, null, 2)}\n`;
}

function addRequestCommand(
  program: Command,
  name: string,
  description: string,
  executor: CommandExecutor,
): void {
  program
    .command(name)
    .description(description)
    .argument("<request-file>", "JSON request file")
    .option("--json", "emit canonical JSON")
    .action(async (requestFile: string, options: { json?: boolean }) => {
      const input = await readJsonFile(requestFile);
      const output = await executor(input as never);
      process.stdout.write(render(output, options.json === true));
    });
}

export function createShapeCli(): Command {
  const program = new Command()
    .name("shape")
    .description(
      "Prepare deterministic delivery assets for native AWS workflows.",
    )
    .version(SHAPE_VERSION);
  registerWorkflowCommands(program);
  registerSetupCommands(program);

  program
    .command("portfolio")
    .description("Review local contribution drafts.")
    .command("validate")
    .description(
      "Check a staged portfolio and list exact bundle contents without publishing.",
    )
    .argument("<file>", "local portfolio JSON")
    .option(
      "--expect-files <file>",
      "JSON array of approved paths relative to the portfolio directory",
    )
    .option("--json", "emit canonical JSON")
    .action(
      async (
        file: string,
        options: { expectFiles?: string; json?: boolean },
      ) => {
        const prepared = await preparePortfolio(file);
        const assets = prepared.map((entry) => {
          // Exercise publication checks locally. Never persist or return this stand-in location.
          const asset = bindPortfolioAsset(entry, {
            bucket: "shape-preview",
            key: "bundle.json",
            versionId: "preview",
          });
          serializeRegistryRecord(asset, entry.nativeDescriptor);
          return {
            assetRef: entry.assetRef,
            directory: entry.directory,
            digest: entry.digest,
            files: entry.bundle.files.map((item) => item.path),
            activationRecipeRefs: asset.activationRecipeRefs,
            publicationState: asset.publicationState,
          };
        });
        if (options.expectFiles) {
          const expected = await readJsonFile(options.expectFiles);
          const actual = assets
            .flatMap((a) => a.files.map((path) => a.directory + "/" + path))
            .sort();
          if (
            !Array.isArray(expected) ||
            !expected.every((path) => typeof path === "string") ||
            new Set(expected).size !== expected.length ||
            canonicalizeJson(expected.sort()) !== canonicalizeJson(actual)
          )
            throw new Error(
              "Staged file list differs from the approved file list. Review the draft before continuing.",
            );
        }
        process.stdout.write(
          render(
            canonicalizeJson({ localOnly: true, assets }),
            options.json === true,
          ),
        );
      },
    );

  addRequestCommand(
    program,
    "inspect",
    "Inspect an explicitly allowlisted customer repository scope.",
    executeInspectCommand,
  );
  const builder = program
    .command("builder")
    .description("Record explicit builder decisions for an activation.");
  builder
    .command("approve-selection")
    .description(
      "Record the FDE's explicit coding-agent confirmation of exact Registry versions.",
    )
    .argument("<discovery-file>", "verified builder discovery receipt")
    .requiredOption("--asset <asset-ref...>", "exact asset references")
    .requiredOption("--approved-by <alias>", "approver alias")
    .requiredOption("--approved-at <timestamp>", "UTC approval timestamp")
    .requiredOption("--mode <mode>", "BOOTSTRAP, EXTEND, or ADAPT")
    .option("--json", "emit canonical JSON")
    .action(
      async (
        discoveryFile: string,
        options: {
          asset: string[];
          approvedBy: string;
          approvedAt: string;
          mode: "ADAPT" | "BOOTSTRAP" | "EXTEND";
          json?: boolean;
        },
      ) => {
        const discovery = await readJsonFile(discoveryFile);
        const output = executeApproveSelectionCommand({
          discovery: discovery as Parameters<
            typeof executeApproveSelectionCommand
          >[0]["discovery"],
          selectedAssetRefs: options.asset,
          approvedByAlias: options.approvedBy,
          approvedAt: options.approvedAt,
          mode: options.mode,
        });
        process.stdout.write(render(output, options.json === true));
      },
    );
  builder
    .command("approve-plan")
    .description(
      "Record the FDE's explicit coding-agent confirmation of one exact activation plan.",
    )
    .argument("<selection-file>", "exact selection approval receipt")
    .argument("<plan-file>", "canonical activation plan")
    .requiredOption("--approved-by <alias>", "approver alias")
    .requiredOption("--approved-at <timestamp>", "UTC approval timestamp")
    .option("--json", "emit canonical JSON")
    .action(
      async (
        selectionFile: string,
        planFile: string,
        options: {
          approvedBy: string;
          approvedAt: string;
          json?: boolean;
        },
      ) => {
        const [approval, plan] = await Promise.all([
          readJsonFile(selectionFile),
          readJsonFile(planFile),
        ]);
        const output = executeApprovePlanCommand({
          approval: approval as Parameters<
            typeof executeApprovePlanCommand
          >[0]["approval"],
          plan: plan as Parameters<typeof executeApprovePlanCommand>[0]["plan"],
          approvedByAlias: options.approvedBy,
          approvedAt: options.approvedAt,
        });
        process.stdout.write(render(output, options.json === true));
      },
    );
  addRequestCommand(
    program,
    "plan",
    "Create a deterministic activation plan.",
    executePlanCommand,
  );
  program
    .command("apply")
    .description(
      "Apply a confirmed activation plan without overwriting customer files.",
    )
    .argument("<request-file>", "JSON request file")
    .option(
      "--force <reason>",
      "interactively acknowledge a verified digest mismatch",
    )
    .option("--json", "emit canonical JSON")
    .action(
      async (
        requestFile: string,
        options: { force?: string; json?: boolean },
      ) => {
        const input = await readJsonFile(requestFile);
        const output = await executeApplyCommand(
          input as Parameters<typeof executeApplyCommand>[0],
          {
            ...(options.force ? { forceReason: options.force } : {}),
            interactiveTerminal:
              process.stdin.isTTY === true && process.stdout.isTTY === true,
          },
        );
        process.stdout.write(render(output, options.json === true));
      },
    );
  addRequestCommand(
    program,
    "proof",
    "Record a legacy operator attestation. This does not establish verified execution.",
    executeProofCommand,
  );
  addRequestCommand(
    program,
    "adapt",
    "Record approval and provenance for modified activated source.",
    executeAdaptCommand,
  );
  addRequestCommand(
    program,
    "recover",
    "Recover an interrupted activation without overwriting customer changes.",
    executeRecoverCommand,
  );
  program
    .command("proof-verify")
    .description(
      "Execute installed gate adapters against exact activated content and record v2 verified proof.",
    )
    .argument("<request-file>", "JSON verification request")
    .requiredOption(
      "--adapter-module <path>",
      "trusted local module exporting gateRegistry",
    )
    .option("--json", "emit canonical JSON")
    .action(
      async (
        requestFile: string,
        options: { adapterModule: string; json?: boolean },
      ) => {
        const module = (await import(
          pathToFileURL(resolve(options.adapterModule)).href
        )) as { gateRegistry?: GateRegistry };
        if (!(module.gateRegistry instanceof GateRegistry))
          throw new TypeError(
            "The trusted module must export a GateRegistry instance.",
          );
        const input = (await readJsonFile(requestFile)) as Parameters<
          typeof executeVerifiedProof
        >[0];
        const proof = await executeVerifiedProof(input, module.gateRegistry);
        process.stdout.write(
          render(canonicalizeJson(proof), options.json === true),
        );
      },
    );
  addRequestCommand(
    program,
    "promote",
    "Prepare a sanitized reusable-asset candidate for review.",
    executePromoteCommand,
  );
  addRequestCommand(
    program,
    "check-upstream",
    "Compare activated assets with supplied current catalog facts.",
    executeCheckUpstreamCommand,
  );
  program
    .command("asset")
    .description("Validate SHAPE asset contracts.")
    .command("validate")
    .description("Validate one SHAPE asset envelope.")
    .argument("<file>", "asset JSON file")
    .option("--contracts <directory>", "SHAPE contracts directory")
    .option("--json", "emit canonical JSON")
    .action(
      async (file: string, options: { contracts?: string; json?: boolean }) => {
        const asset = await readJsonFile(file);
        const output = await executeAssetValidateCommand(
          asset as Parameters<typeof executeAssetValidateCommand>[0],
          options.contracts,
        );
        process.stdout.write(render(output, options.json === true));
      },
    );

  return program;
}

export async function runShapeCli(argv = process.argv): Promise<void> {
  await createShapeCli().parseAsync(argv);
}

const entryPoint = process.argv[1];
if (
  entryPoint !== undefined &&
  existsSync(entryPoint) &&
  import.meta.url === pathToFileURL(realpathSync(entryPoint)).href
) {
  await runShapeCli();
}
