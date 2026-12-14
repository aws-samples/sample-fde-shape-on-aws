import { canonicalizeJson } from "../canonical/index.js";
import {
  assertSha256Digest,
  sha256Bytes,
  sha256Canonical,
} from "../digest/index.js";
import { ShapeError } from "../errors.js";
import { UUID_NAMESPACE_URL, uuidV5 } from "../ids/index.js";
import { assertBoundary } from "../privacy/index.js";
import type { ResolvedS3Artifact } from "../registry/artifacts.js";
import type {
  ActivationManifestEntry,
  ActivationPlan,
  PartnerLifecycleEvent,
  ProofAttestation,
} from "../types/index.js";

export type PartnerEventInput = Omit<
  PartnerLifecycleEvent,
  "eventId" | "schemaVersion"
>;

export interface PartnerEventAttribution {
  podAlias: string;
  engagementRef: string;
  source: PartnerLifecycleEvent["source"];
}

export interface VerifiedFetchFact extends PartnerEventAttribution {
  assetRef: string;
  fetchedAt: string;
  artifact: ResolvedS3Artifact;
}

export interface ProvenEventAttribution {
  source: PartnerLifecycleEvent["source"];
}

export interface ApprovedRegistryFact extends PartnerEventAttribution {
  assetRef: string;
  occurredAt: string;
  status: "APPROVED";
  recordVersion: string;
}

const EVENT_TYPES = new Set<PartnerLifecycleEvent["eventType"]>([
  "SHAPE.AssetActivated",
  "SHAPE.AssetDiscovered",
  "SHAPE.AssetFetched",
  "SHAPE.AssetPromoted",
  "SHAPE.AssetProven",
  "SHAPE.AssetRediscovered",
]);
const EVENT_SOURCES = new Set<PartnerLifecycleEvent["source"]>([
  "SHAPE_CLI",
  "SHAPE_MCP",
]);
const ACTIVATION_MODES = new Set(["ADAPT", "BOOTSTRAP", "EXTEND"] as const);
const PROOF_RESULTS = new Set(["INELIGIBLE", "NOT_PROVEN", "PROVEN"] as const);
const EVENT_KEYS = new Set([
  "schemaVersion",
  "eventId",
  "eventType",
  "occurredAt",
  "assetRef",
  "podAlias",
  "engagementRef",
  "source",
  "activationMode",
  "proofResult",
  "attestationRef",
]);
const UUID_V5 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const ASSET_REF =
  /^(?!.*[0-9]{12})(?!.*arn:)[a-z][a-z0-9.-]{1,126}[a-z0-9]@(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?$/;
const RECIPE_REF =
  /^recipe\.[a-z0-9](?:[a-z0-9.-]{0,124}[a-z0-9])?@(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const ALIAS = /^(?!.*[0-9]{12})[a-z][a-z0-9-]{2,63}$/;
const ENGAGEMENT_REF = /^eng-[a-z0-9]{8,32}$/;
const RELATIVE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]+$/;

function invalid(message: string): never {
  throw new ShapeError("E_SCHEMA_INVALID", message);
}

function assertDateTime(value: string, field: string): void {
  if (!DATE_TIME.test(value) || !Number.isFinite(Date.parse(value))) {
    invalid(`${field} must be an RFC 3339 date-time.`);
  }
}

function assertAssetRef(value: string): void {
  if (value.length > 160 || !ASSET_REF.test(value)) {
    invalid(
      "Lifecycle asset references must identify an exact semantic version.",
    );
  }
}

function assertAttribution(attribution: PartnerEventAttribution): void {
  if (!ALIAS.test(attribution.podAlias)) {
    invalid("Lifecycle events require a valid partner pod alias.");
  }
  if (!ENGAGEMENT_REF.test(attribution.engagementRef)) {
    invalid(
      "Lifecycle events require an opaque eng- reference containing 8 to 32 lowercase alphanumeric characters.",
    );
  }
  if (!EVENT_SOURCES.has(attribution.source)) {
    invalid("Lifecycle events require a supported SHAPE source.");
  }
}

function assertEventSemantics(input: PartnerEventInput): void {
  const hasActivationMode = input.activationMode !== undefined;
  const hasProofResult = input.proofResult !== undefined;
  const hasAttestationRef = input.attestationRef !== undefined;

  if (
    input.eventType === "SHAPE.AssetActivated"
      ? !hasActivationMode
      : hasActivationMode
  ) {
    invalid(
      "Only activation events may contain their required activation mode.",
    );
  }
  if (
    input.eventType === "SHAPE.AssetProven"
      ? !hasProofResult || !hasAttestationRef
      : hasProofResult || hasAttestationRef
  ) {
    invalid(
      "Only proof events may contain their required proof result and attestation digest.",
    );
  }
  if (input.attestationRef !== undefined) {
    assertSha256Digest(input.attestationRef);
  }
}

/**
 * Low-level deterministic event construction. Trusted lifecycle derivations
 * should use the typed functions below.
 */
export function createPartnerEvent(
  input: PartnerEventInput,
): PartnerLifecycleEvent {
  assertEventSemantics(input);
  const event: PartnerLifecycleEvent = {
    schemaVersion: "shape.events.v1",
    eventId: uuidV5(canonicalizeJson(input), UUID_NAMESPACE_URL),
    ...input,
  };
  assertBoundary(event, { partnerEvent: true });
  return event;
}

export function assertPartnerLifecycleEvent(
  event: PartnerLifecycleEvent,
): void {
  if (
    Object.keys(event).some((key) => !EVENT_KEYS.has(key)) ||
    event.schemaVersion !== "shape.events.v1" ||
    !UUID_V5.test(event.eventId) ||
    !EVENT_TYPES.has(event.eventType)
  ) {
    invalid("The lifecycle event does not match shape.events.v1.");
  }
  assertDateTime(event.occurredAt, "Lifecycle event occurredAt");
  assertAssetRef(event.assetRef);
  assertAttribution(event);
  if (
    event.activationMode !== undefined &&
    !ACTIVATION_MODES.has(event.activationMode)
  ) {
    invalid("The lifecycle event has an invalid activation mode.");
  }
  if (
    event.proofResult !== undefined &&
    !PROOF_RESULTS.has(event.proofResult)
  ) {
    invalid("The lifecycle event has an invalid proof result.");
  }
  assertEventSemantics(event);

  const { eventId, schemaVersion: _schemaVersion, ...input } = event;
  const expectedEventId = uuidV5(canonicalizeJson(input), UUID_NAMESPACE_URL);
  if (eventId !== expectedEventId) {
    throw new ShapeError(
      "E_CONFLICT",
      "The lifecycle event ID does not identify its canonical event body.",
    );
  }
  assertBoundary(event, { partnerEvent: true });
}

function derivedEvent(input: PartnerEventInput): PartnerLifecycleEvent {
  const event = createPartnerEvent(input);
  assertPartnerLifecycleEvent(event);
  return event;
}

export function deriveFetchedEvent(
  fact: VerifiedFetchFact,
): PartnerLifecycleEvent {
  assertAssetRef(fact.assetRef);
  assertDateTime(fact.fetchedAt, "Verified fetch fetchedAt");
  assertAttribution(fact);
  if (
    !(fact.artifact.bytes instanceof Uint8Array) ||
    !fact.artifact.bucket ||
    !fact.artifact.key ||
    !fact.artifact.versionId
  ) {
    invalid("A fetched event requires a resolved exact artifact.");
  }
  assertSha256Digest(fact.artifact.digest);
  const observed = sha256Bytes(fact.artifact.bytes);
  if (observed !== fact.artifact.digest) {
    throw new ShapeError(
      "E_DIGEST_MISMATCH",
      "Fetched event derivation requires bytes matching the verified artifact digest.",
      { expected: fact.artifact.digest, observed },
    );
  }
  assertBoundary({
    assetRef: fact.assetRef,
    fetchedAt: fact.fetchedAt,
    podAlias: fact.podAlias,
    engagementRef: fact.engagementRef,
    source: fact.source,
    bucket: fact.artifact.bucket,
    key: fact.artifact.key,
    versionId: fact.artifact.versionId,
    digest: fact.artifact.digest,
  });

  return derivedEvent({
    eventType: "SHAPE.AssetFetched",
    occurredAt: fact.fetchedAt,
    assetRef: fact.assetRef,
    podAlias: fact.podAlias,
    engagementRef: fact.engagementRef,
    source: fact.source,
  });
}

function assertActivationSource(
  entry: ActivationManifestEntry,
  plan: ActivationPlan,
): void {
  if (
    plan.schemaVersion !== "shape.activation-plan.v1" ||
    !UUID_V5.test(plan.planId) ||
    plan.dryRun !== true ||
    !ACTIVATION_MODES.has(plan.mode)
  ) {
    invalid("Activated event derivation requires a valid activation plan.");
  }
  const { planId, ...planBody } = plan;
  if (planId !== uuidV5(canonicalizeJson(planBody), UUID_NAMESPACE_URL)) {
    throw new ShapeError(
      "E_CONFLICT",
      "The activation plan ID does not identify its canonical plan body.",
    );
  }
  if (
    !Number.isInteger(entry.sequence) ||
    entry.sequence < 1 ||
    !RECIPE_REF.test(entry.recipeRef) ||
    entry.targetPaths.length === 0 ||
    new Set(entry.targetPaths).size !== entry.targetPaths.length ||
    entry.targetPaths.some(
      (path) => path.length > 240 || !RELATIVE_PATH.test(path),
    )
  ) {
    invalid("Activated event derivation requires a valid manifest entry.");
  }
  assertAssetRef(entry.assetRef);
  assertDateTime(entry.activatedAt, "Activation manifest activatedAt");
  assertSha256Digest(entry.sourceDigest);
  assertSha256Digest(entry.currentDigest);
  if (
    entry.recipeRef !== plan.recipeRef ||
    entry.planId !== plan.planId ||
    !plan.assetRefs.includes(entry.assetRef) ||
    entry.provenance.origin !== "PARTNER_ASSET" ||
    entry.provenance.originAssetRef !== entry.assetRef ||
    entry.provenance.appliedPlanId !== plan.planId
  ) {
    throw new ShapeError(
      "E_CONFLICT",
      "The activation manifest entry is not linked to the supplied plan and asset.",
    );
  }
  const plannedTargets = new Set(
    plan.actions
      .filter((action) => action.assetRef === entry.assetRef)
      .map((action) => action.targetPath),
  );
  if (entry.targetPaths.some((path) => !plannedTargets.has(path))) {
    throw new ShapeError(
      "E_CONFLICT",
      "The activation manifest entry contains a target absent from its plan.",
    );
  }
  if (entry.digestVerification.status === "OVERRIDDEN") {
    assertSha256Digest(entry.digestVerification.observedDigest);
    assertBoundary(entry.digestVerification.reason);
  } else if (entry.digestVerification.status !== "VERIFIED") {
    invalid("The activation manifest entry has an invalid integrity status.");
  }
}

export function deriveActivatedEvent(
  entry: ActivationManifestEntry,
  plan: ActivationPlan,
  attribution: PartnerEventAttribution,
): PartnerLifecycleEvent {
  assertActivationSource(entry, plan);
  if (entry.state === "CONFLICT_STAGED") {
    throw new ShapeError(
      "E_NOT_ACTIVATED",
      "Conflict-staged material cannot produce an activation lifecycle fact.",
      { assetRef: entry.assetRef, planId: entry.planId },
    );
  }
  assertAttribution(attribution);
  return derivedEvent({
    eventType: "SHAPE.AssetActivated",
    occurredAt: entry.activatedAt,
    assetRef: entry.assetRef,
    podAlias: attribution.podAlias,
    engagementRef: attribution.engagementRef,
    source: attribution.source,
    activationMode: plan.mode,
  });
}

function deriveApprovedRegistryEvent(
  fact: ApprovedRegistryFact,
  eventType:
    "SHAPE.AssetDiscovered" | "SHAPE.AssetPromoted" | "SHAPE.AssetRediscovered",
): PartnerLifecycleEvent {
  assertAttribution(fact);
  assertAssetRef(fact.assetRef);
  assertDateTime(fact.occurredAt, "Registry lifecycle occurredAt");
  if (fact.status !== "APPROVED") {
    invalid("Registry lifecycle events require an approved record.");
  }
  const version = fact.assetRef.slice(fact.assetRef.lastIndexOf("@") + 1);
  if (version !== fact.recordVersion) {
    throw new ShapeError(
      "E_CONFLICT",
      "The approved Registry version does not match the exact asset reference.",
    );
  }
  return derivedEvent({
    eventType,
    occurredAt: fact.occurredAt,
    assetRef: fact.assetRef,
    podAlias: fact.podAlias,
    engagementRef: fact.engagementRef,
    source: fact.source,
  });
}

export function deriveDiscoveredEvent(
  fact: ApprovedRegistryFact,
): PartnerLifecycleEvent {
  return deriveApprovedRegistryEvent(fact, "SHAPE.AssetDiscovered");
}

export function derivePromotedEvent(
  fact: ApprovedRegistryFact,
): PartnerLifecycleEvent {
  return deriveApprovedRegistryEvent(fact, "SHAPE.AssetPromoted");
}

export function deriveRediscoveredEvent(
  fact: ApprovedRegistryFact,
): PartnerLifecycleEvent {
  return deriveApprovedRegistryEvent(fact, "SHAPE.AssetRediscovered");
}

function assertProofAttestation(attestation: ProofAttestation): void {
  if (
    attestation.schemaVersion !== "shape.proof-attestation.v1" ||
    !UUID_V5.test(attestation.attestationId) ||
    !UUID_V5.test(attestation.planId) ||
    !PROOF_RESULTS.has(attestation.result) ||
    attestation.checks.length === 0
  ) {
    invalid("Proven event derivation requires a valid proof attestation.");
  }
  assertAssetRef(attestation.assetRef);
  assertDateTime(attestation.assessedAt, "Proof attestation assessedAt");
  assertAttribution({
    podAlias: attestation.podAlias,
    engagementRef: attestation.engagementRef,
    source: "SHAPE_CLI",
  });
  assertSha256Digest(attestation.manifestRef);
  for (const check of attestation.checks) {
    if (
      !ALIAS.test(check.checkId) ||
      (check.metricAlias !== undefined && !ALIAS.test(check.metricAlias))
    ) {
      invalid("Proof checks require valid generalized aliases.");
    }
    assertSha256Digest(check.evidenceRef);
    for (const value of [check.observedValue, check.threshold]) {
      if (value !== undefined && !Number.isFinite(value)) {
        invalid("Proof metrics must be finite numbers.");
      }
    }
  }
  // New v1 operator attestations remain NOT_PROVEN even when checks say PASS.
  // Retain legacy PROVEN record compatibility; verified reuse requires v2 proof.
  const expectedResult: ProofAttestation["result"] = attestation.integrity
    .overrideUsed
    ? "INELIGIBLE"
    : attestation.result === "NOT_PROVEN"
      ? "NOT_PROVEN"
      : attestation.checks
            .filter((check) => check.required)
            .every(
              (check) =>
                check.outcome === "PASS" &&
                !(
                  check.observedValue !== undefined &&
                  check.threshold !== undefined &&
                  check.observedValue < check.threshold
                ),
            )
        ? "PROVEN"
        : "NOT_PROVEN";
  if (
    attestation.result !== expectedResult ||
    attestation.eligibleForPartnerEvidence !==
      (attestation.result === "PROVEN") ||
    Object.values(attestation.evidenceBoundary).some(
      (included) => included !== false,
    )
  ) {
    throw new ShapeError(
      "E_CONFLICT",
      "The proof attestation result is inconsistent with its verified checks or evidence boundary.",
    );
  }
  const { attestationId, ...attestationBody } = attestation;
  if (
    attestationId !==
    uuidV5(canonicalizeJson(attestationBody), UUID_NAMESPACE_URL)
  ) {
    throw new ShapeError(
      "E_CONFLICT",
      "The proof attestation ID does not identify its canonical body.",
    );
  }
  assertBoundary(attestation);
}

export function deriveProvenEvent(
  attestation: ProofAttestation,
  attribution: ProvenEventAttribution,
): PartnerLifecycleEvent {
  assertProofAttestation(attestation);
  if (!EVENT_SOURCES.has(attribution.source)) {
    invalid("Lifecycle events require a supported SHAPE source.");
  }
  return derivedEvent({
    eventType: "SHAPE.AssetProven",
    occurredAt: attestation.assessedAt,
    assetRef: attestation.assetRef,
    podAlias: attestation.podAlias,
    engagementRef: attestation.engagementRef,
    source: attribution.source,
    proofResult: attestation.result,
    attestationRef: sha256Canonical(attestation),
  });
}

export const createFetchedEventFromVerifiedFetch = deriveFetchedEvent;
export const createActivatedEventFromManifest = deriveActivatedEvent;
export const createProvenEventFromAttestation = deriveProvenEvent;
