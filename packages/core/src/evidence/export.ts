import { assertSha256Digest, sha256Canonical } from "../digest/index.js";
import { assertPartnerLifecycleEvent } from "../events/index.js";
import { canonicalizeJson } from "../canonical/index.js";
import { uuidV5, UUID_NAMESPACE_URL } from "../ids/index.js";
import { assertBoundary } from "../privacy/index.js";
import { assertRuntimeSchema } from "../schema/runtime.js";
import type {
  PartnerLifecycleEvent,
  ProofAttestation,
} from "../types/index.js";

export interface EvidenceExportDestination {
  accountId: string;
  region: string;
  stackName: string;
}

export interface EvidenceExportPreview {
  schemaVersion: "shape.evidence-export-preview.v1";
  previewRef: string;
  destinationRef: string;
  payloadRef: string;
  eventCount: number;
  attestationCount: number;
  rawEvidenceIncluded: false;
  proofClassification: "LEGACY_OPERATOR_ATTESTED" | "LIFECYCLE_ONLY";
}

export interface EvidenceExportApproval {
  schemaVersion: "shape.evidence-export-approval.v1";
  previewRef: string;
  approvedByAlias: string;
  approvedAt: string;
  disclosureBasis: "SYNTHETIC" | "PARTNER_OWNED" | "CUSTOMER_PERMISSION";
  permissionRef?: string;
}

/**
 * A reviewed disclosure declaration, not a signature or a legal consent service.
 * Raw material and destination coordinates remain customer-local.
 */
export async function createEvidenceExportPreview(input: {
  destination: EvidenceExportDestination;
  events: readonly PartnerLifecycleEvent[];
  attestation?: ProofAttestation;
}): Promise<EvidenceExportPreview> {
  const { accountId, region, stackName } = input.destination;
  if (
    !/^\d{12}$/.test(accountId) ||
    !/^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region) ||
    !/^[A-Za-z][A-Za-z0-9-]{0,127}$/.test(stackName)
  ) {
    throw new Error(
      "An exact partner account, Region and stack are required for export.",
    );
  }
  if (input.events.length === 0)
    throw new Error("No lifecycle events to export.");
  const seen = new Set<string>();
  for (const event of input.events) {
    assertPartnerLifecycleEvent(event);
    if (seen.has(event.eventId)) throw new Error("Duplicate export event ID.");
    seen.add(event.eventId);
  }
  if (input.attestation !== undefined) {
    await assertRuntimeSchema("shape.proof-attestation.v1", input.attestation);
    assertBoundary(input.attestation);
    const { attestationId, ...body } = input.attestation;
    if (attestationId !== uuidV5(canonicalizeJson(body), UUID_NAMESPACE_URL)) {
      throw new Error(
        "Attestation identity does not match its exact export body.",
      );
    }
    const digest = sha256Canonical(input.attestation);
    if (
      !input.events.some(
        (event) =>
          event.eventType === "SHAPE.AssetProven" &&
          event.attestationRef === digest &&
          event.assetRef === input.attestation?.assetRef &&
          event.proofResult === input.attestation?.result &&
          event.engagementRef === input.attestation?.engagementRef &&
          event.podAlias === input.attestation?.podAlias,
      )
    ) {
      throw new Error("Attestation has no matching exact lifecycle event.");
    }
  }
  const body = {
    schemaVersion: "shape.evidence-export-preview.v1" as const,
    destinationRef: sha256Canonical(input.destination),
    payloadRef: sha256Canonical({
      events: [...input.events].sort((a, b) =>
        a.eventId.localeCompare(b.eventId),
      ),
      ...(input.attestation === undefined
        ? {}
        : { attestation: input.attestation }),
    }),
    eventCount: input.events.length,
    attestationCount: input.attestation === undefined ? 0 : 1,
    rawEvidenceIncluded: false as const,
    proofClassification:
      input.attestation === undefined
        ? ("LIFECYCLE_ONLY" as const)
        : ("LEGACY_OPERATOR_ATTESTED" as const),
  };
  const preview = { ...body, previewRef: sha256Canonical(body) };
  assertBoundary(preview);
  return preview;
}

export function assertEvidenceExportApproval(
  approval: EvidenceExportApproval | undefined,
  preview: EvidenceExportPreview,
): void {
  const { previewRef, ...previewBody } = preview;
  if (previewRef !== sha256Canonical(previewBody)) {
    throw new Error("Export preview does not match its exact body.");
  }
  assertBoundary(preview);
  const keys = new Set([
    "schemaVersion",
    "previewRef",
    "approvedByAlias",
    "approvedAt",
    "disclosureBasis",
    "permissionRef",
  ]);
  if (
    approval === undefined ||
    approval === null ||
    Array.isArray(approval) ||
    typeof approval !== "object" ||
    Object.keys(approval).some((key) => !keys.has(key)) ||
    approval.schemaVersion !== "shape.evidence-export-approval.v1" ||
    approval.previewRef !== preview.previewRef ||
    !/^(?!.*[0-9]{12})[a-z][a-z0-9-]{2,63}$/.test(approval.approvedByAlias) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      approval.approvedAt,
    ) ||
    !Number.isFinite(Date.parse(approval.approvedAt)) ||
    !["SYNTHETIC", "PARTNER_OWNED", "CUSTOMER_PERMISSION"].includes(
      approval.disclosureBasis,
    )
  ) {
    throw new Error(
      "Export requires an explicit disclosure approval for this exact preview.",
    );
  }
  if (
    approval.disclosureBasis === "CUSTOMER_PERMISSION" &&
    approval.permissionRef === undefined
  ) {
    throw new Error(
      "Customer-derived export requires a customer permission reference.",
    );
  }
  if (approval.permissionRef !== undefined)
    assertSha256Digest(approval.permissionRef);
  assertBoundary(approval);
}
