import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  approveBuilderPlan,
  approveBuilderSelection,
  buildArtifactBundle,
  canonicalizeJson,
  createBuilderDiscoveryReceipt,
  planActivation,
  sha256Canonical,
  type ActivationRecipe,
  type CustomerBaseline,
  type ShapeAsset,
} from "../../packages/core/dist/index.js";
import { activateP2PEngagement } from "../../scripts/activate-p2p-engagement.mjs";

async function readExample<T>(name: string): Promise<T> {
  return JSON.parse(
    await readFile(
      resolve("contracts", "examples", "valid", `${name}.json`),
      "utf8",
    ),
  ) as T;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(resolve(path, ".."), { recursive: true });
  await writeFile(path, `${canonicalizeJson(value)}\n`);
}

async function setupActivation() {
  const workspace = await mkdtemp(join(tmpdir(), "shape-builder-activation-"));
  const evidenceRoot = join(workspace, "evidence");
  const customerRepository = join(workspace, "customer-repository");
  const blueprintRoot = join(workspace, "artifacts", "blueprint");
  const skillRoot = join(workspace, "artifacts", "skill");
  await mkdir(blueprintRoot, { recursive: true });
  await mkdir(join(skillRoot, "skills", "document-review"), {
    recursive: true,
  });
  await mkdir(customerRepository, { recursive: true });
  await writeFile(join(blueprintRoot, "README.md"), "# Blueprint\n");
  await writeFile(
    join(skillRoot, "skills", "document-review", "SKILL.md"),
    "# Document review\n",
  );

  const template = await readExample<ShapeAsset>("asset");
  const blueprintBundle = await buildArtifactBundle(blueprintRoot);
  const blueprint: ShapeAsset = {
    ...template,
    source: { ...template.source, digest: blueprintBundle.digest },
  };
  const skillBundle = await buildArtifactBundle(skillRoot);
  const skill: ShapeAsset = {
    ...structuredClone(template),
    kind: "SKILL",
    recordType: "SKILL",
    name: "document-review",
    displayName: "Document Review",
    source: {
      ...template.source,
      uri: "https://artifacts.example.org/document-review/releases/1.0.0",
      immutableRef: "release-1.0.0",
      digest: skillBundle.digest,
    },
  };
  const selectedAssets = [
    { asset: blueprint, artifactRoot: blueprintRoot, explicitlySelected: true },
    { asset: skill, artifactRoot: skillRoot, explicitlySelected: true },
  ];
  const recipe = await readExample<ActivationRecipe>("activation-recipe");
  const baseline = await readExample<CustomerBaseline>("customer-baseline");
  const plan = await planActivation({
    repoRoot: customerRepository,
    baseline,
    selectedAssets,
    recipe,
    mode: "EXTEND",
    inputs: { "runtime-alias": "primary-runtime" },
  });
  const requestDigest =
    "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const candidates = selectedAssets.map(({ asset }) => ({
    assetRef: `${asset.kind.toLowerCase().replaceAll("_", "-")}.${asset.name}@${asset.version}`,
    artifactDigest: asset.source.digest,
    kind: asset.kind,
    recordType: asset.recordType,
    status: "APPROVED" as const,
    displayName: asset.displayName,
    description: asset.description,
    matchedOn: ["document-review"],
    prerequisites: asset.applicability.prerequisites,
    knownLimitations: asset.proof.knownLimitations,
  }));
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
    candidates,
  });
  const selection = approveBuilderSelection({
    discovery,
    selectedAssetRefs: plan.assetRefs,
    approvedByAlias: "partner-fde",
    approvedAt: "2026-09-28T18:00:00Z",
    mode: "EXTEND",
    approvalMechanism: "CODING_AGENT_CONFIRMATION",
  });
  const planApproval = approveBuilderPlan({
    approval: selection,
    plan,
    approvedByAlias: "partner-fde",
    approvedAt: "2026-09-28T18:01:00Z",
    approvalMechanism: "CODING_AGENT_CONFIRMATION",
  });
  const exactSelection = {
    schemaVersion: "shape.reference-selection.v1",
    useCaseAlias: selection.useCaseAlias,
    mode: selection.mode,
    selectedAssetRefs: selection.selectedAssetRefs,
    confirmedByAlias: selection.approvedByAlias,
    selectionRationale: "Exact MCP-approved selection.",
    assets: selection.selectedAssetRefs.map((assetRef) => ({
      assetRef,
      status: "APPROVED",
      digestVerified: true,
      exactVersionRetrieved: true,
    })),
  };
  await Promise.all([
    writeJson(join(evidenceRoot, "builder-discovery.json"), discovery),
    writeJson(join(evidenceRoot, "builder-selection-approval.json"), selection),
    writeJson(join(evidenceRoot, "activation-plan.json"), plan),
    writeJson(join(evidenceRoot, "exact-selection.json"), exactSelection),
    writeJson(join(workspace, ".shape/private/activation-input.json"), {
      selectedAssets,
      recipe,
      selection: exactSelection,
    }),
  ]);
  const planApprovalPath = join(workspace, "plan-approval.json");
  await writeJson(planApprovalPath, planApproval);
  return {
    workspace,
    customerRepository,
    planApprovalPath,
    plan,
    planApproval,
    exactSelection,
  };
}

describe("approval-bound P2P activation", () => {
  it("activates only after exact plan approval and links all evidence", async () => {
    const fixture = await setupActivation();
    const summary = await activateP2PEngagement({
      workspace: fixture.workspace,
      planApproval: fixture.planApprovalPath,
      activatedAt: "2026-09-28T18:02:00Z",
      podAlias: "pod-alpha",
      engagementRef: "eng-demo0001",
    });

    expect(summary.status).toBe("ACTIVATED");
    expect(summary.overwrittenFileCount).toBe(0);
    expect(summary.selectionApprovalMechanism).toBe(
      "CODING_AGENT_CONFIRMATION",
    );
    expect(summary.planApprovalMechanism).toBe("CODING_AGENT_CONFIRMATION");
    expect(summary.activationSource).toBe("SHAPE_CLI");
    expect(
      await readFile(
        join(fixture.customerRepository, "skills/document-review/SKILL.md"),
        "utf8",
      ),
    ).toBe("# Document review\n");

    const applyResult = JSON.parse(
      await readFile(
        join(fixture.workspace, "evidence/apply-result.json"),
        "utf8",
      ),
    );
    const provenance = JSON.parse(
      await readFile(
        join(fixture.workspace, "evidence/builder-activation-provenance.json"),
        "utf8",
      ),
    );
    expect(provenance.planApprovalId).toBe(fixture.planApproval.approvalId);
    expect(provenance.planId).toBe(fixture.plan.planId);
    expect(provenance.artifactVerificationDigest).toBe(
      sha256Canonical(fixture.exactSelection),
    );
    expect(provenance.applyResultDigest).toBe(sha256Canonical(applyResult));
  });

  it("rejects activation before approval without writing customer files", async () => {
    const fixture = await setupActivation();
    await expect(
      activateP2PEngagement({
        workspace: fixture.workspace,
        planApproval: fixture.planApprovalPath,
        activatedAt: "2026-09-28T18:00:30Z",
        podAlias: "pod-alpha",
        engagementRef: "eng-demo0001",
      }),
    ).rejects.toThrow(/at or after the explicit plan approval/);
    await expect(
      readFile(
        join(fixture.customerRepository, "skills/document-review/SKILL.md"),
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      readFile(join(fixture.workspace, "evidence/apply-result.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });
});
