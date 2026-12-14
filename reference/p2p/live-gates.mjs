import { join, relative, resolve } from "node:path";
import {
  canonicalizeJson,
  GateRegistry,
  digestTargetPaths,
} from "../../packages/core/dist/index.js";
import { verifyP2PRuntimeBinding } from "../../scripts/verify-p2p-runtime-binding.mjs";
import { runP2PLiveProof } from "../../scripts/run-p2p-live-proof.mjs";
import { verifyDeployedP2PSurface } from "./deployed-surface.mjs";

export function nativeProofOverlayPaths(options, additional = []) {
  const local = (path) =>
    relative(resolve(options.customerRepository), resolve(path))
      .split("\\")
      .join("/");
  return [
    ...new Set([
      local(join(options.projectRoot, "agentcore/agentcore.json")),
      local(
        join(
          options.projectRoot,
          `app/${options.harnessName ?? "ShapeP2PHarness"}/harness.yaml`,
        ),
      ),
      local(
        join(
          options.projectRoot,
          `app/${options.harnessName ?? "ShapeP2PHarness"}/system-prompt.md`,
        ),
      ),
      local(join(options.projectRoot, "policies/p2p/read-tools.cedar")),
      local(join(options.projectRoot, "policies/p2p/approved-write.cedar")),
      local(options.promptFile),
      local(options.expectedResultFile),
      ...additional,
    ]),
  ].sort();
}

/**
 * Installed trusted adapter. It executes a NEW invocation, trace-backed evaluation
 * and policy denial. Importing historical PASS summaries is deliberately unsupported.
 * AWS deployment is a separate operator-reviewed operation.
 */
export function createP2PLiveGateRegistry(options) {
  return new GateRegistry([
    {
      id: "p2p-live-agentcore",
      version: "1.2.0",
      evidenceMode: "LIVE_AWS",
      async execute(context) {
        if (resolve(context.repoRoot) !== resolve(options.customerRepository))
          throw new Error(
            "The gate must execute in the proof's selected customer repository.",
          );
        const overlay = nativeProofOverlayPaths(
          options,
          options.additionalOverlayPaths,
        );
        if (
          (await digestTargetPaths(context.repoRoot, overlay)) !==
          context.overlayDigest
        )
          throw new Error(
            "Live proof must bind the actual native configuration, policy files and invocation prompt.",
          );
        const output = join(
          context.repoRoot,
          ".shape/live-runs",
          context.runId,
          "runtime-binding.json",
        );
        const binding = await verifyP2PRuntimeBinding({
          ...options,
          planId: context.planId,
          output,
        });
        if (
          !binding.boundAssets.some(
            (entry) => entry.assetRef === context.assetRef,
          )
        )
          throw new Error(
            "The proof asset is not part of this exact runtime binding.",
          );
        const deployedSurface = await verifyDeployedP2PSurface(options);
        let executedEvidence;
        const result = await runP2PLiveProof({
          ...options,
          // Installed v2 proofs always start a fresh session; historical
          // caller-supplied session IDs cannot supply this run's evidence.
          sessionId: undefined,
          evidenceDirectory: join(
            context.repoRoot,
            ".shape/live-runs",
            context.runId,
            "summaries",
          ),
          onEvidence: async (value) => {
            executedEvidence = value;
          },
        });
        if (!executedEvidence)
          throw new Error(
            "The native execution did not return its actual evidence.",
          );
        return {
          outcome: result.status === "LIVE_PROOF_PASSED" ? "PASS" : "FAIL",
          evidence: Buffer.from(
            canonicalizeJson({
              runId: context.runId,
              binding,
              executedEvidence,
              deployedSurface,
            }),
          ),
        };
      },
    },
  ]);
}
