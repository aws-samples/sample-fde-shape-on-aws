import { describe, expect, it } from "vitest";

import {
  approveBuilderPlan,
  approveBuilderSelection,
  assertApprovedBuilderPlan,
  assertApprovedBuilderSelection,
  canonicalizeJson,
  createBuilderActivationProvenance,
  createBuilderDiscoveryReceipt,
  formatRegistryDescription,
  UUID_NAMESPACE_URL,
  verifyRegistryCandidates,
  uuidV5,
  type ActivationPlan,
  type ApprovedRegistryRecord,
  type BuilderDiscoveryCandidate,
  type BuilderUseCaseIntent,
} from "../../packages/core/dist/index.js";

const intent: BuilderUseCaseIntent = {
  schemaVersion: "shape.builder-intent.v1",
  requestDigest:
    "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  useCaseAlias: "invoice-exception-resolution",
  businessOutcome:
    "Resolve supplier invoice exceptions using governed customer controls.",
  requiredCapabilities: [
    "approval-bound-writeback",
    "invoice-triage",
    "three-way-match",
  ],
  targetPlatforms: ["amazon-bedrock-agentcore", "sap-odata"],
  constraints: [
    "customer-data-remains-local",
    "human-approval-for-risky-writes",
  ],
};

const candidates: BuilderDiscoveryCandidate[] = [
  {
    assetRef: "skill.invoice-triage@1.0.0",
    artifactDigest:
      "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
    kind: "SKILL",
    recordType: "SKILL",
    status: "APPROVED",
    displayName: "Invoice Triage",
    description: "Applies domain-specific invoice exception triage.",
    matchedOn: ["invoice-triage", "three-way-match"],
    prerequisites: ["purchase-order-read"],
    knownLimitations: ["Customer tolerance rules remain authoritative."],
  },
  {
    assetRef: "mcp.sap-p2p@1.0.0",
    artifactDigest:
      "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
    kind: "MCP",
    recordType: "MCP",
    status: "APPROVED",
    displayName: "SAP P2P Tools",
    description: "Provides read and approval-bound write tools.",
    matchedOn: ["approval-bound-writeback", "sap-odata"],
    prerequisites: ["customer-managed-sap-credentials"],
    knownLimitations: ["No credentials are included."],
  },
];

function approvedRecord(
  candidate: BuilderDiscoveryCandidate,
): ApprovedRegistryRecord {
  const separator = candidate.assetRef.lastIndexOf("@");
  return {
    recordId: `record-${candidate.kind.toLowerCase()}`,
    name: `shape.${candidate.assetRef.slice(0, separator)}`,
    recordType: candidate.recordType,
    recordVersion: candidate.assetRef.slice(separator + 1),
    status: "APPROVED",
    displayName: candidate.displayName,
    description: formatRegistryDescription({
      description: candidate.description,
      applicability: {
        useCaseFamilies: [],
        businessTasks: [],
        compatibleTargets: [],
        prerequisites: candidate.prerequisites,
        incompatibleWhen: [],
      },
      proof: {
        enforcement: "DOCUMENTED",
        knownLimitations: candidate.knownLimitations,
      },
      source: {
        uri: `s3://shape-test-artifacts/${candidate.kind.toLowerCase()}/bundle.json?versionId=test-version`,
        immutableRef: "versionId:test-version",
        digest:
          "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
        license: "MIT-0",
        provenance: "ORIGINAL",
      },
    }),
    descriptors:
      candidate.recordType === "SKILL"
        ? { agentSkillsDefinition: { data: "{}" } }
        : { mcpServer: { data: "{}" } },
  };
}

function planFor(refs: string[]): ActivationPlan {
  const deterministic = {
    schemaVersion: "shape.activation-plan.v1" as const,
    mode: "EXTEND" as const,
    baselineRef:
      "sha256:1111111111111111111111111111111111111111111111111111111111111111",
    recipeRef: "p2p@1.0.0",
    assetRefs: [...refs].sort(),
    dryRun: true as const,
    actions: [],
    handoffs: [],
    unresolved: [],
  };
  return {
    planId: uuidV5(canonicalizeJson(deterministic), UUID_NAMESPACE_URL),
    ...deterministic,
  };
}

describe("coding-agent builder journey", () => {
  it("rejects unsupported Registry record types before offering a candidate", async () => {
    await expect(
      verifyRegistryCandidates(
        {
          registryId: "registry-for-test",
          intent,
          candidates: [
            {
              assetRef: candidates[0]!.assetRef,
              matchedOn: candidates[0]!.matchedOn,
            },
          ],
        },
        {
          findExact: async () => ({
            ...approvedRecord(candidates[0]!),
            recordType: "GATEWAY",
          }),
        },
      ),
    ).rejects.toMatchObject({ code: "E_SCHEMA_INVALID" });
  });

  it("rejects changed discovery metadata while retaining original approval IDs", () => {
    const discovery = createBuilderDiscoveryReceipt({ intent, candidates });
    const approval = approveBuilderSelection({
      discovery,
      selectedAssetRefs: candidates.map((candidate) => candidate.assetRef),
      approvedByAlias: "partner-fde",
      approvedAt: "2026-11-17T20:00:00Z",
      mode: "EXTEND",
      approvalMechanism: "MCP_FORM_ELICITATION",
    });
    const changed = structuredClone(discovery);
    changed.candidates[0]!.artifactDigest = `sha256:${"b".repeat(64)}`;
    expect(() => assertApprovedBuilderSelection(changed, approval)).toThrow();
    const changedEvidence = structuredClone(discovery);
    changedEvidence.registryEvidenceDigest = `sha256:${"b".repeat(64)}`;
    expect(() =>
      approveBuilderSelection({
        discovery: changedEvidence,
        selectedAssetRefs: approval.selectedAssetRefs,
        approvedByAlias: "partner-fde",
        approvedAt: approval.approvedAt,
        mode: approval.mode,
        approvalMechanism: approval.approvalMechanism,
      }),
    ).toThrow();
  });

  it("creates deterministic discovery and explicit human approval receipts", () => {
    const discovery = createBuilderDiscoveryReceipt({ intent, candidates });
    const rerun = createBuilderDiscoveryReceipt({
      intent,
      candidates: [...candidates].reverse(),
    });
    expect(rerun).toEqual(discovery);
    expect(discovery.rawPromptStored).toBe(false);
    expect(discovery.rawRegistryResponseStored).toBe(false);

    const approval = approveBuilderSelection({
      discovery,
      selectedAssetRefs: candidates.map((candidate) => candidate.assetRef),
      approvedByAlias: "partner-fde",
      approvedAt: "2026-09-28T18:00:00Z",
      mode: "EXTEND",
      approvalMechanism: "MCP_FORM_ELICITATION",
    });
    expect(approval.humanApproved).toBe(true);
    expect(approval.automaticSelection).toBe(false);
    expect(() =>
      assertApprovedBuilderSelection(discovery, approval),
    ).not.toThrow();
  });

  it("rejects assets that discovery did not offer", () => {
    const discovery = createBuilderDiscoveryReceipt({ intent, candidates });
    expect(() =>
      approveBuilderSelection({
        discovery,
        selectedAssetRefs: ["skill.unoffered@1.0.0"],
        approvedByAlias: "partner-fde",
        approvedAt: "2026-09-28T18:00:00Z",
        mode: "EXTEND",
        approvalMechanism: "MCP_FORM_ELICITATION",
      }),
    ).toThrow(/not offered/);
  });

  it("detects approval tampering and provenance substitution", () => {
    const discovery = createBuilderDiscoveryReceipt({ intent, candidates });
    const approval = approveBuilderSelection({
      discovery,
      selectedAssetRefs: candidates.map((candidate) => candidate.assetRef),
      approvedByAlias: "partner-fde",
      approvedAt: "2026-09-28T18:00:00Z",
      mode: "EXTEND",
      approvalMechanism: "MCP_FORM_ELICITATION",
    });
    expect(() =>
      assertApprovedBuilderSelection(discovery, {
        ...approval,
        selectedAssetRefs: ["skill.invoice-triage@1.0.0"],
      }),
    ).toThrow(/does not match/);

    expect(() =>
      createBuilderActivationProvenance({
        discovery,
        approval,
        planApproval: approveBuilderPlan({
          approval,
          plan: planFor(approval.selectedAssetRefs),
          approvedByAlias: "partner-fde",
          approvedAt: "2026-09-28T18:01:00Z",
          approvalMechanism: "MCP_FORM_ELICITATION",
        }),
        planId: planFor(approval.selectedAssetRefs).planId,
        artifactVerificationDigest:
          "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        applyResultDigest:
          "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
        fetchedAssetRefs: approval.selectedAssetRefs,
        activatedAssetRefs: ["skill.unoffered@1.0.0"],
        conflictCount: 0,
      }),
    ).toThrow(/approved selection/);
  });

  it("links only digests and opaque receipt identifiers", () => {
    const discovery = createBuilderDiscoveryReceipt({ intent, candidates });
    const approval = approveBuilderSelection({
      discovery,
      selectedAssetRefs: candidates.map((candidate) => candidate.assetRef),
      approvedByAlias: "partner-fde",
      approvedAt: "2026-09-28T18:00:00Z",
      mode: "EXTEND",
      approvalMechanism: "MCP_FORM_ELICITATION",
    });
    const plan = planFor(approval.selectedAssetRefs);
    const planApproval = approveBuilderPlan({
      approval,
      plan,
      approvedByAlias: "partner-fde",
      approvedAt: "2026-09-28T18:01:00Z",
      approvalMechanism: "MCP_FORM_ELICITATION",
    });
    const provenance = createBuilderActivationProvenance({
      discovery,
      approval,
      planApproval,
      planId: plan.planId,
      artifactVerificationDigest:
        "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      applyResultDigest:
        "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      fetchedAssetRefs: approval.selectedAssetRefs,
      activatedAssetRefs: approval.selectedAssetRefs,
      conflictCount: 1,
    });
    expect(provenance.intentDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(provenance.requestDigest).toBe(intent.requestDigest);
    expect(provenance.planApprovalId).toBe(planApproval.approvalId);
    expect(provenance.rawPromptStored).toBe(false);
    expect(provenance.rawRegistryResponseStored).toBe(false);
    expect(provenance.customerIdentifiersIncluded).toBe(false);
  });

  it("re-verifies every coding-agent candidate as an exact approved Registry record", async () => {
    const records = new Map(
      candidates.map((candidate) => [
        candidate.assetRef,
        approvedRecord(candidate),
      ]),
    );
    const discovery = await verifyRegistryCandidates(
      {
        registryId: "registry-for-test",
        intent,
        candidates: candidates.map(({ assetRef, matchedOn }) => ({
          assetRef,
          matchedOn,
        })),
      },
      {
        findExact: async ({ name, recordVersion }) =>
          records.get(`${name.slice("shape.".length)}@${recordVersion}`),
      },
    );
    expect(discovery.candidates).toEqual(
      [...candidates].sort((left, right) =>
        left.assetRef.localeCompare(right.assetRef),
      ),
    );

    await expect(
      verifyRegistryCandidates(
        {
          registryId: "registry-for-test",
          intent,
          candidates: [
            {
              assetRef: "skill.unapproved@1.0.0",
              matchedOn: ["invoice-triage"],
            },
          ],
        },
        { findExact: async () => undefined },
      ),
    ).rejects.toThrow(/not an exact approved Registry record/);
  });

  it("fails closed when Registry discovery presents no candidates", async () => {
    await expect(
      verifyRegistryCandidates(
        {
          registryId: "registry-for-test",
          intent,
          candidates: [],
        },
        {
          findExact: async () => {
            throw new Error("The Registry consumer must not be called.");
          },
        },
      ),
    ).rejects.toThrow(/requires a registry and candidates/);
  });

  it("binds plan approval to the exact selected assets and canonical plan body", () => {
    const discovery = createBuilderDiscoveryReceipt({ intent, candidates });
    const selection = approveBuilderSelection({
      discovery,
      selectedAssetRefs: candidates.map((candidate) => candidate.assetRef),
      approvedByAlias: "partner-fde",
      approvedAt: "2026-09-28T18:00:00Z",
      mode: "EXTEND",
      approvalMechanism: "MCP_FORM_ELICITATION",
    });
    const plan = planFor(selection.selectedAssetRefs);
    const approval = approveBuilderPlan({
      approval: selection,
      plan,
      approvedByAlias: "partner-fde",
      approvedAt: "2026-09-28T18:01:00Z",
      approvalMechanism: "MCP_FORM_ELICITATION",
    });
    expect(() =>
      assertApprovedBuilderPlan(selection, plan, approval),
    ).not.toThrow();
    expect(() =>
      assertApprovedBuilderPlan(
        selection,
        { ...plan, recipeRef: "substituted@9.9.9" },
        approval,
      ),
    ).toThrow(/canonical plan body/);
  });
});
