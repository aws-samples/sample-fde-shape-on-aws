import {
  UUID_NAMESPACE_URL,
  canonicalizeJson,
  createPartnerEvent,
  sha256Canonical,
  uuidV5,
} from "../packages/core/dist/index.js";

const assetRef = "shape.domain-pack.partner-owned-delivery-domain-pack@1.0.0";
const planId = uuidV5("shape-m3-live-plan", UUID_NAMESPACE_URL);

const attestationBody = {
  schemaVersion: "shape.proof-attestation.v1",
  assetRef,
  planId,
  manifestRef: sha256Canonical({
    assetRef,
    activationMode: "EXTEND",
    artifactVerified: true,
  }),
  podAlias: "pod-alpha",
  engagementRef: "eng-1a2b3c4d",
  assessedAt: "2026-09-21T23:20:00Z",
  result: "PROVEN",
  eligibleForPartnerEvidence: true,
  checks: [
    {
      checkId: "artifact-integrity",
      checkType: "POLICY",
      required: true,
      outcome: "PASS",
      metricAlias: "digest-match",
      observedValue: 1,
      threshold: 1,
      evidenceRef: sha256Canonical({
        check: "exact-version-and-digest",
        outcome: "PASS",
      }),
    },
  ],
  integrity: { overrideUsed: false },
  evidenceBoundary: {
    rawEvidenceIncluded: false,
    customerIdentifiersIncluded: false,
    promptsIncluded: false,
    tracesIncluded: false,
  },
};

const attestation = {
  attestationId: uuidV5(canonicalizeJson(attestationBody), UUID_NAMESPACE_URL),
  ...attestationBody,
};
const attestationRef = sha256Canonical(attestation);

const events = [
  createPartnerEvent({
    eventType: "SHAPE.AssetActivated",
    occurredAt: "2026-09-21T23:00:00Z",
    assetRef,
    podAlias: "pod-alpha",
    engagementRef: "eng-1a2b3c4d",
    source: "SHAPE_CLI",
    activationMode: "EXTEND",
  }),
  createPartnerEvent({
    eventType: "SHAPE.AssetActivated",
    occurredAt: "2026-09-21T23:10:00Z",
    assetRef,
    podAlias: "pod-beta",
    engagementRef: "eng-5e6f7a8b",
    source: "SHAPE_MCP",
    activationMode: "ADAPT",
  }),
  createPartnerEvent({
    eventType: "SHAPE.AssetProven",
    occurredAt: "2026-09-21T23:20:00Z",
    assetRef,
    podAlias: "pod-alpha",
    engagementRef: "eng-1a2b3c4d",
    source: "SHAPE_CLI",
    proofResult: "PROVEN",
    attestationRef,
  }),
];

process.stdout.write(
  `${canonicalizeJson({ attestation, attestationRef, events })}\n`,
);
