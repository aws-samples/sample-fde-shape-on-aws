import { readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";

import { assertNoCredentials } from "../../packages/core/dist/index.js";
import { createAwsWorkflowPorts } from "./workflow-ports.mjs";

// This is a normal customer integration, not a scenario or video context.
// Installation is explicit host configuration; an MCP request cannot replace it.
const configPath = process.env.SHAPE_WORKFLOW_CONFIG;
if (!configPath)
  throw new Error(
    "Set SHAPE_WORKFLOW_CONFIG to the host-owned AWS workflow configuration.",
  );
const config = JSON.parse(await readFile(resolve(configPath), "utf8"));
assertNoCredentials(config);
if (typeof config.repositoryRoot !== "string" || !config.repositoryRoot)
  throw new Error(
    "Configure the explicitly authorized customer repositoryRoot.",
  );
const repositoryRoot = await realpath(resolve(config.repositoryRoot));
export const authorizedRepositoryRoot = repositoryRoot;
const ports = createAwsWorkflowPorts(config);

export async function createWorkflowContext(operation, input) {
  if (operation.includes("contribution"))
    throw new Error(
      "This customer reader integration does not install publisher or curator authority.",
    );
  if (
    "repoRoot" in input &&
    (await realpath(resolve(input.repoRoot))) !== repositoryRoot
  )
    throw new Error(
      "The workflow repository differs from the host-authorized customer repository.",
    );
  return { ports, artifactLimits: config.artifactLimits };
}
