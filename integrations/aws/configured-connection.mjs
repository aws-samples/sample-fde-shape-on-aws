import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { createAwsWorkflowPorts } from "./workflow-ports.mjs";
import { contained } from "../setup/config.mjs";
import { assertIdentity, profileIdentity } from "../setup/diagnostics.mjs";
import {
  boundContributions,
  createContributionPorts,
} from "../setup/contributions.mjs";

export async function connectionAdapter(config, dependencies = {}) {
  const authorizedRepositoryRoot = await realpath(config.repositoryRoot);
  const ports = (dependencies.workflowPorts ?? createAwsWorkflowPorts)(config);
  return {
    authorizedRepositoryRoot,
    async createWorkflowContext(operation, input) {
      if (
        "repoRoot" in input &&
        (await realpath(resolve(input.repoRoot))) !== authorizedRepositoryRoot
      )
        throw new Error(
          "The workflow repository is not the host-authorized workspace.",
        );
      if (operation === "prepare-contribution") {
        if (
          config.mode !== "partner" ||
          !config.capabilities.includes("submit")
        )
          throw new Error(
            "Contribution preparation requires an explicit partner submit connection.",
          );
        if (
          input.reproduction !== "PARTNER_OWNED" ||
          !contained(
            authorizedRepositoryRoot,
            await realpath(resolve(input.repoRoot, input.candidateDir)),
          )
        )
          throw new Error(
            "This stock adapter prepares partner-owned workspace material only. Keep customer reproductions in a separate approved partner workspace.",
          );
      }
      if (
        [
          "submit-contribution",
          "review-contribution",
          "approve-contribution",
        ].includes(operation)
      ) {
        if (config.mode !== "partner")
          throw new Error(
            "Customer connections install no publisher or curator authority.",
          );
        const authority =
          operation === "submit-contribution" ? "publisher" : "curator";
        if (!config[`${authority}Profile`])
          throw new Error("The required partner authority is not installed.");
        if (dependencies.verifyIdentity)
          await dependencies.verifyIdentity(config, operation);
        else {
          const identity = await profileIdentity(
            config,
            config[`${authority}Profile`],
            config[`${authority}RoleArn`],
          );
          if (identity.Account !== config.registryOwnerAccount)
            throw new Error(
              "The contribution identity differs from the configured partner account.",
            );
        }
        const prepared = await (dependencies.prepare ?? boundContributions)(
          config,
        );
        const matches = prepared.filter(
          (asset) => asset.digest === input.packageDigest,
        );
        if (matches.length !== 1)
          throw new Error(
            "The requested package is not one exact host-bound contribution.",
          );
        return {
          ports,
          artifactLimits: config.artifactLimits,
          publicationPorts: createContributionPorts(
            config,
            matches[0],
            operation,
            input.preview,
            dependencies,
          ),
        };
      }
      if (["resolve-selection", "prepare-activation"].includes(operation)) {
        if (dependencies.verifyIdentity)
          await dependencies.verifyIdentity(config, operation);
        else assertIdentity(await profileIdentity(config), config);
      }
      return { ports, artifactLimits: config.artifactLimits };
    },
  };
}
