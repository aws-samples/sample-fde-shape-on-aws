#!/usr/bin/env node
import process from "node:process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  activateWorkflow,
  assertApprovedBuilderPlan,
  assertApprovedBuilderSelection,
  canonicalizeJson,
  deriveActivatedEvent,
  loadManifest,
  sha256Canonical,
  workflowArtifactVerificationDigest,
  writeLocalLifecycleEvent,
} from "../packages/core/dist/index.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function option(name, fallback) {
  const prefix = `--${name}=`;
  return (
    process.argv
      .slice(2)
      .find((entry) => entry.startsWith(prefix))
      ?.slice(prefix.length) ?? fallback
  );
}

function required(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing required value ${label}.`);
  }
  return value;
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${canonicalizeJson(value)}\n`, { flag: "wx" });
}

export async function activateP2PEngagement(options) {
  const activationSource = options.activationSource ?? "SHAPE_CLI";
  if (!["SHAPE_CLI", "SHAPE_MCP"].includes(activationSource))
    throw new Error("Use an actual supported activation transport.");
  const workspace = resolve(options.workspace);
  const evidenceRoot = join(workspace, "evidence");
  const customerRepository = join(workspace, "customer-repository");
  const [
    discovery,
    selectionApproval,
    planApproval,
    plan,
    exactSelection,
    privateInput,
  ] = await Promise.all([
    readJson(
      options.discoveryReceipt
        ? resolve(options.discoveryReceipt)
        : join(evidenceRoot, "builder-discovery.json"),
    ),
    readJson(join(evidenceRoot, "builder-selection-approval.json")),
    readJson(resolve(options.planApproval)),
    readJson(join(evidenceRoot, "activation-plan.json")),
    readJson(join(evidenceRoot, "exact-selection.json")),
    readJson(join(workspace, ".shape/private/activation-input.json")),
  ]);

  assertApprovedBuilderSelection(discovery, selectionApproval);
  assertApprovedBuilderPlan(selectionApproval, plan, planApproval);
  if (
    !Number.isFinite(Date.parse(options.activatedAt)) ||
    Date.parse(options.activatedAt) < Date.parse(planApproval.approvedAt)
  ) {
    throw new Error(
      "Activation time must be at or after the explicit plan approval.",
    );
  }

  const verifiedSourceDigest =
    privateInput.workflowArtifactVerificationDigest ??
    // Retained pre-workflow plans still bind their actual selected sources,
    // not merely the sanitized exact-selection receipt.
    workflowArtifactVerificationDigest(privateInput.selectedAssets);
  const { applyResult, provenance } = await activateWorkflow({
    discovery,
    selectionApproval,
    planApproval,
    artifactVerificationDigest: verifiedSourceDigest,
    repoRoot: customerRepository,
    plan,
    recipe: privateInput.recipe,
    selectedAssets: privateInput.selectedAssets,
    confirm: true,
    activatedAt: options.activatedAt,
    actorAlias: planApproval.approvedByAlias,
  });
  const manifest = await loadManifest(customerRepository);
  const activatedEvents = manifest.entries
    .filter(
      (entry) =>
        entry.planId === plan.planId && entry.state !== "CONFLICT_STAGED",
    )
    .map((entry) =>
      deriveActivatedEvent(entry, plan, {
        podAlias: options.podAlias,
        engagementRef: options.engagementRef,
        source: activationSource,
      }),
    );
  const eventRoot = join(evidenceRoot, "events");
  for (const event of activatedEvents) {
    await writeLocalLifecycleEvent(eventRoot, event);
  }

  await writeJson(
    join(evidenceRoot, "builder-plan-approval.json"),
    planApproval,
  );
  await writeJson(join(evidenceRoot, "apply-result.json"), applyResult);
  const applyResultDigest = sha256Canonical(applyResult);
  const artifactVerificationDigest = sha256Canonical(exactSelection);
  await writeJson(join(evidenceRoot, "builder-activation-provenance.json"), {
    ...provenance,
    // Compatibility: this existing field remains the sanitized exact-selection
    // evidence hash. Actual verified source binding is separately named.
    artifactVerificationDigest,
    workflowArtifactVerificationDigest: verifiedSourceDigest,
  });
  const summary = {
    schemaVersion: "shape.p2p-builder-activation-summary.v1",
    status: "ACTIVATED",
    planId: plan.planId,
    selectionId: selectionApproval.selectionId,
    approvalId: planApproval.approvalId,
    selectionApprovalMechanism: selectionApproval.approvalMechanism,
    planApprovalMechanism: planApproval.approvalMechanism,
    requestDigest: discovery.requestDigest,
    artifactVerificationDigest,
    workflowArtifactVerificationDigest: verifiedSourceDigest,
    applyResultDigest,
    writtenFileCount: applyResult.written.length,
    stagedFileCount: applyResult.staged.length,
    overwrittenFileCount: 0,
    lifecycleEventCount: activatedEvents.length,
    activationSource,
    rawPromptStored: false,
    customerIdentifiersIncluded: false,
  };
  await writeJson(
    join(evidenceRoot, "builder-activation-summary.json"),
    summary,
  );
  return summary;
}

async function main() {
  const summary = await activateP2PEngagement({
    workspace: option("workspace", ".shape/work/demo-first"),
    planApproval: required(option("plan-approval"), "--plan-approval"),
    discoveryReceipt: option("discovery-receipt"),
    activatedAt: required(option("activated-at"), "--activated-at"),
    podAlias: option("pod-alias", "pod-alpha"),
    engagementRef: option("engagement-ref", "eng-demo0001"),
  });
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

const entryPoint = process.argv[1];
if (
  entryPoint !== undefined &&
  import.meta.url === pathToFileURL(resolve(entryPoint)).href
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
