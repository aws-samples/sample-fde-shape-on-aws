import { describe, expect, it } from "vitest";

import {
  canonicalizeJson,
  deriveActivatedEvent,
  deriveDiscoveredEvent,
  deriveFetchedEvent,
  derivePromotedEvent,
  deriveProvenEvent,
  deriveRediscoveredEvent,
  sha256Bytes,
  sha256Canonical,
  UUID_NAMESPACE_URL,
  uuidV5,
  type ActivationManifestEntry,
  type ActivationPlan,
  type ProofAttestation,
} from "../../packages/core/dist/index.js";

const assetRef = "skill.document-review@1.0.0";
const planBody = {
  schemaVersion: "shape.activation-plan.v1" as const,
  mode: "EXTEND" as const,
  baselineRef: sha256Bytes("baseline"),
  recipeRef: "recipe.harness-foundation@1.0.0",
  assetRefs: [assetRef],
  dryRun: true as const,
  actions: [
    {
      actionId: "action-12345678",
      classification: "ADD_NEW" as const,
      assetRef,
      sourcePath: "skills/document-review/SKILL.md",
      sourceDigest: sha256Bytes("source"),
      targetPath: "skills/document-review/SKILL.md",
      rationale: "The target is absent.",
      dependsOn: [],
    },
  ],
  handoffs: [],
  unresolved: [],
};
const plan: ActivationPlan = {
  planId: uuidV5(canonicalizeJson(planBody), UUID_NAMESPACE_URL),
  ...planBody,
};
const manifestEntry: ActivationManifestEntry = {
  sequence: 1,
  assetRef,
  recipeRef: plan.recipeRef,
  sourceDigest: sha256Bytes("artifact"),
  currentDigest: sha256Bytes("activated"),
  targetPaths: ["skills/document-review/SKILL.md"],
  planId: plan.planId,
  activatedAt: "2026-09-21T18:00:00Z",
  actorAlias: "partner-fde",
  state: "UNCHANGED",
  digestVerification: { status: "VERIFIED" },
  provenance: {
    origin: "PARTNER_ASSET",
    originAssetRef: assetRef,
    appliedPlanId: plan.planId,
  },
};

function proofAttestation(
  overrides: Partial<Omit<ProofAttestation, "attestationId">> = {},
): ProofAttestation {
  const body = {
    schemaVersion: "shape.proof-attestation.v1" as const,
    assetRef,
    planId: plan.planId,
    manifestRef: sha256Canonical({
      schemaVersion: "shape.activation-manifest.v1",
      manifestRevision: 1,
      entries: [manifestEntry],
    }),
    podAlias: "pod-north",
    engagementRef: "eng-4f6a72d1",
    assessedAt: "2026-09-21T18:10:00Z",
    result: "PROVEN" as const,
    eligibleForPartnerEvidence: true,
    checks: [
      {
        checkId: "quality-gate",
        checkType: "EVALUATION" as const,
        required: true,
        outcome: "PASS" as const,
        evidenceRef: sha256Bytes("local-evidence"),
      },
    ],
    integrity: { overrideUsed: false },
    evidenceBoundary: {
      rawEvidenceIncluded: false as const,
      customerIdentifiersIncluded: false as const,
      promptsIncluded: false as const,
      tracesIncluded: false as const,
    },
    ...overrides,
  };
  return {
    attestationId: uuidV5(canonicalizeJson(body), UUID_NAMESPACE_URL),
    ...body,
  };
}

describe("M7 lifecycle derivation", () => {
  it("derives fetched facts only from digest-verified artifact bytes", () => {
    const bytes = Buffer.from("verified artifact");
    const event = deriveFetchedEvent({
      assetRef,
      fetchedAt: "2026-09-21T17:55:00Z",
      podAlias: "pod-north",
      engagementRef: "eng-4f6a72d1",
      source: "SHAPE_MCP",
      artifact: {
        bucket: "shape-artifacts",
        key: "assets/document-review/1.0.0/package.tgz",
        versionId: "version-001",
        digest: sha256Bytes(bytes),
        bytes,
      },
    });

    expect(event).toMatchObject({
      eventType: "SHAPE.AssetFetched",
      occurredAt: "2026-09-21T17:55:00Z",
      assetRef,
      engagementRef: "eng-4f6a72d1",
    });
    expect(() =>
      deriveFetchedEvent({
        assetRef,
        fetchedAt: "2026-09-21T17:55:00Z",
        podAlias: "pod-north",
        engagementRef: "eng-4f6a72d1",
        source: "SHAPE_MCP",
        artifact: {
          bucket: "shape-artifacts",
          key: "assets/document-review/1.0.0/package.tgz",
          versionId: "version-001",
          digest: sha256Bytes("different bytes"),
          bytes,
        },
      }),
    ).toThrow(/E_DIGEST_MISMATCH|matching the verified artifact digest/);
  });

  it("derives activation identity, time, and mode from linked records", () => {
    expect(
      deriveActivatedEvent(manifestEntry, plan, {
        podAlias: "pod-north",
        engagementRef: "eng-4f6a72d1",
        source: "SHAPE_CLI",
      }),
    ).toMatchObject({
      eventType: "SHAPE.AssetActivated",
      occurredAt: manifestEntry.activatedAt,
      assetRef,
      activationMode: "EXTEND",
    });

    expect(() =>
      deriveActivatedEvent(
        {
          ...manifestEntry,
          provenance: {
            ...manifestEntry.provenance,
            originAssetRef: "skill.other-review@1.0.0",
          },
        },
        plan,
        {
          podAlias: "pod-north",
          engagementRef: "eng-4f6a72d1",
          source: "SHAPE_CLI",
        },
      ),
    ).toThrow(/not linked/);

    expect(() =>
      deriveActivatedEvent(
        { ...manifestEntry, state: "CONFLICT_STAGED" },
        plan,
        {
          podAlias: "pod-north",
          engagementRef: "eng-4f6a72d1",
          source: "SHAPE_CLI",
        },
      ),
    ).toThrow(/cannot produce an activation/);
  });

  it("derives discovery, promotion, and rediscovery from approved exact records", () => {
    const fact = {
      assetRef,
      occurredAt: "2026-09-21T18:20:00Z",
      podAlias: "pod-north",
      engagementRef: "eng-4f6a72d1",
      source: "SHAPE_MCP" as const,
      status: "APPROVED" as const,
      recordVersion: "1.0.0",
    };
    expect(deriveDiscoveredEvent(fact).eventType).toBe("SHAPE.AssetDiscovered");
    expect(derivePromotedEvent(fact).eventType).toBe("SHAPE.AssetPromoted");
    expect(
      deriveRediscoveredEvent({
        ...fact,
        podAlias: "pod-south",
        engagementRef: "eng-9b23d91c",
      }).eventType,
    ).toBe("SHAPE.AssetRediscovered");
    expect(() =>
      derivePromotedEvent({ ...fact, recordVersion: "1.1.0" }),
    ).toThrow(/does not match/);
  });

  it("derives proof result and digest from the attestation", () => {
    const attestation = proofAttestation();
    const event = deriveProvenEvent(attestation, { source: "SHAPE_CLI" });

    expect(event).toMatchObject({
      eventType: "SHAPE.AssetProven",
      occurredAt: attestation.assessedAt,
      assetRef,
      podAlias: attestation.podAlias,
      engagementRef: "eng-4f6a72d1",
      proofResult: "PROVEN",
      attestationRef: sha256Canonical(attestation),
    });
    expect(() =>
      deriveProvenEvent(
        proofAttestation({
          eligibleForPartnerEvidence: false,
        }),
        { source: "SHAPE_CLI" },
      ),
    ).toThrow(/inconsistent/);
  });

  it("rejects non-opaque engagement references at derivation boundaries", () => {
    expect(() =>
      deriveActivatedEvent(manifestEntry, plan, {
        podAlias: "pod-north",
        engagementRef: "engagement-neutral",
        source: "SHAPE_CLI",
      }),
    ).toThrow(/opaque eng-/);
  });
});
