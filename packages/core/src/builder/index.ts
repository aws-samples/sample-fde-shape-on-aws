import { canonicalizeJson } from "../canonical/index.js";
import { sha256Canonical } from "../digest/index.js";
import { ShapeError } from "../errors.js";
import { UUID_NAMESPACE_URL, uuidV5 } from "../ids/index.js";
import { assertBoundary, validateBoundary } from "../privacy/index.js";
import type { ActivationMode, ShapeAsset } from "../types/index.js";
import type {
  ApprovedRegistryRecord,
  RegistryConsumer,
} from "../registry/adapter.js";
import { parseRegistryDescription } from "../registry/serialization.js";
import type { ActivationPlan } from "../types/index.js";
import { assertActivationPlanIntegrity } from "../plan/index.js";

const ALIAS = /^[a-z][a-z0-9-]{2,63}$/;
const USE_CASE_ALIAS = /^[a-z][a-z0-9-]{2,95}$/;
const ASSET_REF =
  /^[a-z][a-z0-9.-]{1,126}[a-z0-9]@(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?$/;
const DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const SHA256 = /^sha256:[a-f0-9]{64}$/;

export interface BuilderUseCaseIntent {
  schemaVersion: "shape.builder-intent.v1";
  requestDigest: string;
  useCaseAlias: string;
  businessOutcome: string;
  requiredCapabilities: string[];
  targetPlatforms: string[];
  constraints: string[];
}

export interface BuilderDiscoveryCandidate {
  assetRef: string;
  artifactDigest: string;
  kind: ShapeAsset["kind"];
  recordType: ShapeAsset["recordType"];
  status: "APPROVED";
  displayName: string;
  description: string;
  matchedOn: string[];
  prerequisites: string[];
  knownLimitations: string[];
}

export interface BuilderDiscoveryReceipt {
  schemaVersion: "shape.builder-discovery.v1";
  discoveryId: string;
  requestDigest: string;
  intentDigest: string;
  useCaseAlias: string;
  registryTool: "search_discoverable_registry_records";
  authorization: "AWS_RAM_CONSUMER";
  registryEvidenceDigest: string;
  candidates: BuilderDiscoveryCandidate[];
  rawPromptStored: false;
  rawRegistryResponseStored: false;
}

export interface BuilderSelectionApproval {
  schemaVersion: "shape.builder-selection.v1";
  selectionId: string;
  discoveryId: string;
  intentDigest: string;
  useCaseAlias: string;
  mode: ActivationMode;
  selectedAssetRefs: string[];
  approvedByAlias: string;
  approvedAt: string;
  decision: "APPROVE_EXACT_SELECTION";
  approvalMechanism: BuilderApprovalMechanism;
  humanApproved: true;
  automaticSelection: false;
  rawPromptStored: false;
}

export interface BuilderPlanApproval {
  schemaVersion: "shape.builder-plan-approval.v1";
  approvalId: string;
  selectionId: string;
  planId: string;
  approvedByAlias: string;
  approvedAt: string;
  decision: "APPROVE_EXACT_PLAN";
  approvalMechanism: BuilderApprovalMechanism;
  humanApproved: true;
  automaticApproval: false;
}

export type BuilderApprovalMechanism =
  | "CODING_AGENT_CONFIRMATION"
  | "MCP_FORM_ELICITATION"
  | "TERMINAL_CONFIRMATION";

export interface BuilderActivationProvenance {
  schemaVersion: "shape.builder-activation-provenance.v1";
  requestDigest: string;
  intentDigest: string;
  discoveryId: string;
  selectionId: string;
  planApprovalId: string;
  planId: string;
  artifactVerificationDigest: string;
  applyResultDigest: string;
  selectedAssetRefs: string[];
  fetchedAssetRefs: string[];
  activatedAssetRefs: string[];
  conflictCount: number;
  rawPromptStored: false;
  rawRegistryResponseStored: false;
  customerIdentifiersIncluded: false;
}

export interface CreateDiscoveryReceiptInput {
  intent: BuilderUseCaseIntent;
  candidates: BuilderDiscoveryCandidate[];
}

export interface ApproveBuilderSelectionInput {
  discovery: BuilderDiscoveryReceipt;
  selectedAssetRefs: string[];
  approvedByAlias: string;
  approvedAt: string;
  mode: ActivationMode;
  approvalMechanism: BuilderApprovalMechanism;
}

export interface VerifyRegistryCandidatesInput {
  registryId: string;
  intent: BuilderUseCaseIntent;
  candidates: Array<{
    assetRef: string;
    matchedOn: string[];
  }>;
}

export interface VerifyPresentedRegistryCandidatesInput {
  intent: BuilderUseCaseIntent;
  candidates: Array<{
    assetRef: string;
    matchedOn: string[];
    record: ApprovedRegistryRecord;
  }>;
}

export interface ApproveBuilderPlanInput {
  approval: BuilderSelectionApproval;
  plan: ActivationPlan;
  approvedByAlias: string;
  approvedAt: string;
  approvalMechanism: BuilderApprovalMechanism;
}

function invalid(message: string): never {
  throw new ShapeError("E_SCHEMA_INVALID", message);
}

function assertApprovalMechanism(value: BuilderApprovalMechanism): void {
  if (
    value !== "CODING_AGENT_CONFIRMATION" &&
    value !== "MCP_FORM_ELICITATION" &&
    value !== "TERMINAL_CONFIRMATION"
  ) {
    invalid("The builder approval mechanism is invalid.");
  }
}

function uniqueSorted(values: string[], label: string): string[] {
  const normalized = values.map((value) => value.trim()).filter(Boolean);
  const unique = [...new Set(normalized)].sort();
  if (unique.length !== normalized.length) {
    invalid(`${label} must not contain duplicates.`);
  }
  return unique;
}

function assertIntent(intent: BuilderUseCaseIntent): void {
  if (
    intent.schemaVersion !== "shape.builder-intent.v1" ||
    !SHA256.test(intent.requestDigest) ||
    !USE_CASE_ALIAS.test(intent.useCaseAlias) ||
    intent.businessOutcome.trim().length < 8
  ) {
    invalid("The builder intent is invalid.");
  }
  for (const [values, label] of [
    [intent.requiredCapabilities, "requiredCapabilities"],
    [intent.targetPlatforms, "targetPlatforms"],
    [intent.constraints, "constraints"],
  ] as const) {
    if (!Array.isArray(values) || values.length === 0) {
      invalid(`Builder intent ${label} must not be empty.`);
    }
    uniqueSorted([...values], label);
  }
  assertBoundary(intent);
}

function assertCandidate(candidate: BuilderDiscoveryCandidate): void {
  if (
    !ASSET_REF.test(candidate.assetRef) ||
    !SHA256.test(candidate.artifactDigest) ||
    !["AGENT", "MCP", "SKILL", "CUSTOM"].includes(candidate.recordType) ||
    !(
      [
        "AGENT",
        "DECISION_RECORD",
        "DELIVERY_GUIDE",
        "DOMAIN_PACK",
        "EVALUATION_PACK",
        "HARNESS_BLUEPRINT",
        "MCP",
        "POLICY_PACK",
        "SKILL",
      ].includes(candidate.kind) || /^com\.[a-z0-9.-]+$/.test(candidate.kind)
    ) ||
    validateBoundary(candidate.kind).issues.some(
      (issue) => issue.code !== "E_URL_OR_HOSTNAME",
    ) ||
    candidate.status !== "APPROVED" ||
    candidate.displayName.trim().length === 0 ||
    candidate.description.trim().length === 0 ||
    candidate.matchedOn.length === 0 ||
    candidate.knownLimitations.length === 0
  ) {
    invalid("The builder discovery candidate is invalid.");
  }
  uniqueSorted(candidate.matchedOn, "candidate matchedOn");
  uniqueSorted(candidate.prerequisites, "candidate prerequisites");
  uniqueSorted(candidate.knownLimitations, "candidate knownLimitations");
  // A validated reverse-domain kind is a contract identifier, not a hostname.
  // Scan every other field without weakening the general privacy boundary.
  const { kind: _kind, ...boundaryCandidate } = candidate;
  assertBoundary(boundaryCandidate);
}

function assetParts(ref: string): {
  name: string;
  recordName: string;
  version: string;
} {
  if (!ASSET_REF.test(ref))
    invalid("Candidate refs must use an exact semantic version.");
  const separator = ref.lastIndexOf("@");
  const name = ref.slice(0, separator);
  return {
    name,
    recordName: `shape.${name}`,
    version: ref.slice(separator + 1),
  };
}

function kindFromAssetRef(ref: string): ShapeAsset["kind"] {
  const stable = assetParts(ref).name;
  const prefix = stable.slice(0, stable.indexOf("."));
  const known: Record<string, ShapeAsset["kind"]> = {
    agent: "AGENT",
    "decision-record": "DECISION_RECORD",
    "delivery-guide": "DELIVERY_GUIDE",
    "domain-pack": "DOMAIN_PACK",
    "evaluation-pack": "EVALUATION_PACK",
    "harness-blueprint": "HARNESS_BLUEPRINT",
    mcp: "MCP",
    "policy-pack": "POLICY_PACK",
    skill: "SKILL",
  };
  return known[prefix] ?? `com.project-shape.${prefix}`;
}

function candidateFromRecord(
  ref: string,
  matchedOn: string[],
  record: ApprovedRegistryRecord,
): BuilderDiscoveryCandidate {
  const exact = assetParts(ref);
  if (
    record.name !== exact.recordName ||
    record.recordVersion !== exact.version ||
    record.status !== "APPROVED"
  ) {
    throw new ShapeError(
      "E_CONFLICT",
      "Registry verification returned a different candidate.",
    );
  }
  let prerequisites: string[] = [];
  let knownLimitations = [
    "Review the immutable artifact and customer-local controls before activation.",
  ];
  let description =
    record.description ??
    "Approved Registry record. Review its exact artifact after selection.";
  const deliveryMetadata =
    record.description === undefined
      ? undefined
      : parseRegistryDescription(record.description);
  if (deliveryMetadata === undefined) {
    throw new ShapeError(
      "E_CONFLICT",
      "The approved Registry record does not expose SHAPE immutable artifact metadata.",
      { assetRef: ref },
    );
  }
  description = deliveryMetadata.description;
  prerequisites = deliveryMetadata.prerequisites;
  knownLimitations = deliveryMetadata.knownLimitations;
  if (record.descriptors.custom?.data !== undefined) {
    const asset = JSON.parse(record.descriptors.custom.data) as {
      applicability?: { prerequisites?: unknown };
      proof?: { knownLimitations?: unknown };
    };
    if (Array.isArray(asset.applicability?.prerequisites)) {
      prerequisites = asset.applicability.prerequisites.filter(
        (entry): entry is string => typeof entry === "string",
      );
    }
    if (Array.isArray(asset.proof?.knownLimitations)) {
      knownLimitations = asset.proof.knownLimitations.filter(
        (entry): entry is string => typeof entry === "string",
      );
    }
  }
  return {
    assetRef: ref,
    artifactDigest: deliveryMetadata.artifact.digest,
    kind: kindFromAssetRef(ref),
    recordType: record.recordType as ShapeAsset["recordType"],
    status: "APPROVED",
    displayName: record.displayName ?? record.name,
    description,
    matchedOn: uniqueSorted(matchedOn, "candidate matchedOn"),
    prerequisites: uniqueSorted(prerequisites, "candidate prerequisites"),
    knownLimitations: uniqueSorted(
      knownLimitations,
      "candidate knownLimitations",
    ),
  };
}

export function verifyPresentedRegistryCandidates(
  input: VerifyPresentedRegistryCandidatesInput,
): BuilderDiscoveryReceipt {
  if (input.candidates.length === 0) {
    invalid("Registry verification requires candidates.");
  }
  const refs = uniqueSorted(
    input.candidates.map((candidate) => candidate.assetRef),
    "candidate asset refs",
  );
  const byRef = new Map(
    input.candidates.map((candidate) => [candidate.assetRef, candidate]),
  );
  const candidates = refs.map((ref) => {
    const candidate = byRef.get(ref);
    if (candidate === undefined) {
      invalid("Registry verification omitted a candidate.");
    }
    return candidateFromRecord(ref, candidate.matchedOn, candidate.record);
  });
  return createBuilderDiscoveryReceipt({ intent: input.intent, candidates });
}

export async function verifyRegistryCandidates(
  input: VerifyRegistryCandidatesInput,
  consumer: Pick<RegistryConsumer, "findExact">,
): Promise<BuilderDiscoveryReceipt> {
  if (input.registryId.trim().length === 0 || input.candidates.length === 0) {
    invalid("Registry verification requires a registry and candidates.");
  }
  const refs = uniqueSorted(
    input.candidates.map((candidate) => candidate.assetRef),
    "candidate asset refs",
  );
  const rationale = new Map(
    input.candidates.map((candidate) => [
      candidate.assetRef,
      candidate.matchedOn,
    ]),
  );
  const candidates: BuilderDiscoveryCandidate[] = [];
  for (const ref of refs) {
    const exact = assetParts(ref);
    const record = await consumer.findExact({
      registryId: input.registryId,
      name: exact.recordName,
      recordVersion: exact.version,
    });
    if (record === undefined) {
      throw new ShapeError(
        "E_CONFLICT",
        "A coding-agent candidate is not an exact approved Registry record.",
        { assetRef: ref },
      );
    }
    candidates.push(candidateFromRecord(ref, rationale.get(ref) ?? [], record));
  }
  return createBuilderDiscoveryReceipt({ intent: input.intent, candidates });
}

export function createBuilderDiscoveryReceipt(
  input: CreateDiscoveryReceiptInput,
): BuilderDiscoveryReceipt {
  assertIntent(input.intent);
  if (input.candidates.length === 0) {
    invalid("Builder discovery must return at least one candidate.");
  }
  input.candidates.forEach(assertCandidate);
  const candidates = [...input.candidates].sort((left, right) =>
    left.assetRef.localeCompare(right.assetRef),
  );
  if (
    new Set(candidates.map((candidate) => candidate.assetRef)).size !==
    candidates.length
  ) {
    invalid(
      "Builder discovery candidates must have unique exact asset references.",
    );
  }
  const intentDigest = sha256Canonical(input.intent);
  const body = {
    requestDigest: input.intent.requestDigest,
    intentDigest,
    useCaseAlias: input.intent.useCaseAlias,
    registryTool: "search_discoverable_registry_records" as const,
    authorization: "AWS_RAM_CONSUMER" as const,
    registryEvidenceDigest: sha256Canonical(candidates),
    candidates,
    rawPromptStored: false as const,
    rawRegistryResponseStored: false as const,
  };
  const receipt: BuilderDiscoveryReceipt = {
    schemaVersion: "shape.builder-discovery.v1",
    discoveryId: uuidV5(canonicalizeJson(body), UUID_NAMESPACE_URL),
    ...body,
  };
  assertBoundary({
    ...receipt,
    candidates: receipt.candidates.map(
      ({ kind: _kind, ...candidate }) => candidate,
    ),
  });
  return receipt;
}

export function assertBuilderDiscoveryIntegrity(
  discovery: BuilderDiscoveryReceipt,
): void {
  if (
    discovery.schemaVersion !== "shape.builder-discovery.v1" ||
    discovery.registryTool !== "search_discoverable_registry_records" ||
    discovery.authorization !== "AWS_RAM_CONSUMER" ||
    discovery.rawPromptStored !== false ||
    discovery.rawRegistryResponseStored !== false ||
    !SHA256.test(discovery.requestDigest) ||
    !SHA256.test(discovery.intentDigest) ||
    !Array.isArray(discovery.candidates) ||
    discovery.candidates.length === 0
  ) {
    invalid("The builder discovery receipt is invalid.");
  }
  discovery.candidates.forEach(assertCandidate);
  const refs = discovery.candidates.map((candidate) => candidate.assetRef);
  if (new Set(refs).size !== refs.length) {
    invalid("The builder discovery receipt contains duplicate exact versions.");
  }
  const { schemaVersion: _schemaVersion, discoveryId, ...body } = discovery;
  if (
    discovery.registryEvidenceDigest !==
      sha256Canonical(discovery.candidates) ||
    discoveryId !== uuidV5(canonicalizeJson(body), UUID_NAMESPACE_URL)
  ) {
    throw new ShapeError(
      "E_CONFLICT",
      "The builder discovery metadata no longer matches its exact receipt.",
    );
  }
}

export function approveBuilderSelection(
  input: ApproveBuilderSelectionInput,
): BuilderSelectionApproval {
  assertApprovalMechanism(input.approvalMechanism);
  assertBuilderDiscoveryIntegrity(input.discovery);
  if (
    input.discovery.schemaVersion !== "shape.builder-discovery.v1" ||
    !ALIAS.test(input.approvedByAlias) ||
    !DATE_TIME.test(input.approvedAt) ||
    !Number.isFinite(Date.parse(input.approvedAt)) ||
    input.discovery.rawPromptStored !== false
  ) {
    invalid("The builder selection approval is invalid.");
  }
  const selectedAssetRefs = uniqueSorted(
    input.selectedAssetRefs,
    "selectedAssetRefs",
  );
  if (selectedAssetRefs.length === 0) {
    invalid("The FDE must explicitly select at least one exact asset.");
  }
  const candidateRefs = new Set(
    input.discovery.candidates.map((candidate) => candidate.assetRef),
  );
  const unoffered = selectedAssetRefs.filter((ref) => !candidateRefs.has(ref));
  if (unoffered.length > 0) {
    invalid(
      "The selection contains assets that were not offered by discovery.",
    );
  }
  const identity = {
    discoveryId: input.discovery.discoveryId,
    selectedAssetRefs,
    approvedByAlias: input.approvedByAlias,
    approvedAt: input.approvedAt,
    mode: input.mode,
  };
  const approval: BuilderSelectionApproval = {
    schemaVersion: "shape.builder-selection.v1",
    selectionId: uuidV5(canonicalizeJson(identity), UUID_NAMESPACE_URL),
    discoveryId: input.discovery.discoveryId,
    intentDigest: input.discovery.intentDigest,
    useCaseAlias: input.discovery.useCaseAlias,
    mode: input.mode,
    selectedAssetRefs,
    approvedByAlias: input.approvedByAlias,
    approvedAt: input.approvedAt,
    decision: "APPROVE_EXACT_SELECTION",
    approvalMechanism: input.approvalMechanism,
    humanApproved: true,
    automaticSelection: false,
    rawPromptStored: false,
  };
  assertBoundary(approval);
  return approval;
}

export function assertApprovedBuilderSelection(
  discovery: BuilderDiscoveryReceipt,
  approval: BuilderSelectionApproval,
): void {
  const rebuilt = approveBuilderSelection({
    discovery,
    selectedAssetRefs: approval.selectedAssetRefs,
    approvedByAlias: approval.approvedByAlias,
    approvedAt: approval.approvedAt,
    mode: approval.mode,
    approvalMechanism: approval.approvalMechanism,
  });
  if (
    approval.humanApproved !== true ||
    approval.automaticSelection !== false ||
    approval.rawPromptStored !== false ||
    canonicalizeJson(rebuilt) !== canonicalizeJson(approval)
  ) {
    throw new ShapeError(
      "E_CONFLICT",
      "The builder selection approval does not match its discovery receipt.",
    );
  }
}

export function approveBuilderPlan(
  input: ApproveBuilderPlanInput,
): BuilderPlanApproval {
  assertApprovalMechanism(input.approvalMechanism);
  assertActivationPlanIntegrity(input.plan);
  if (
    !ALIAS.test(input.approvedByAlias) ||
    !DATE_TIME.test(input.approvedAt) ||
    !Number.isFinite(Date.parse(input.approvedAt))
  ) {
    invalid("The builder plan approval is invalid.");
  }
  const selected = [...input.approval.selectedAssetRefs].sort();
  const planned = [...input.plan.assetRefs].sort();
  if (canonicalizeJson(selected) !== canonicalizeJson(planned)) {
    throw new ShapeError(
      "E_CONFLICT",
      "The activation plan does not match the human-approved selection.",
    );
  }
  const body = {
    selectionId: input.approval.selectionId,
    planId: input.plan.planId,
    approvedByAlias: input.approvedByAlias,
    approvedAt: input.approvedAt,
    decision: "APPROVE_EXACT_PLAN" as const,
    approvalMechanism: input.approvalMechanism,
    humanApproved: true as const,
    automaticApproval: false as const,
  };
  const approval: BuilderPlanApproval = {
    schemaVersion: "shape.builder-plan-approval.v1",
    approvalId: uuidV5(canonicalizeJson(body), UUID_NAMESPACE_URL),
    ...body,
  };
  assertBoundary(approval);
  return approval;
}

export function assertApprovedBuilderPlan(
  selection: BuilderSelectionApproval,
  plan: ActivationPlan,
  approval: BuilderPlanApproval,
): void {
  const rebuilt = approveBuilderPlan({
    approval: selection,
    plan,
    approvedByAlias: approval.approvedByAlias,
    approvedAt: approval.approvedAt,
    approvalMechanism: approval.approvalMechanism,
  });
  if (canonicalizeJson(rebuilt) !== canonicalizeJson(approval)) {
    throw new ShapeError(
      "E_CONFLICT",
      "The builder plan approval does not match the exact activation plan.",
    );
  }
}

export function createBuilderActivationProvenance(input: {
  discovery: BuilderDiscoveryReceipt;
  approval: BuilderSelectionApproval;
  planApproval: BuilderPlanApproval;
  planId: string;
  artifactVerificationDigest: string;
  applyResultDigest: string;
  fetchedAssetRefs: string[];
  activatedAssetRefs: string[];
  conflictCount: number;
}): BuilderActivationProvenance {
  assertApprovedBuilderSelection(input.discovery, input.approval);
  if (
    input.planApproval.selectionId !== input.approval.selectionId ||
    input.planApproval.planId !== input.planId
  ) {
    throw new ShapeError(
      "E_CONFLICT",
      "Activation provenance does not match the approved plan.",
    );
  }
  const fetchedAssetRefs = uniqueSorted(
    input.fetchedAssetRefs,
    "fetchedAssetRefs",
  );
  const activatedAssetRefs = uniqueSorted(
    input.activatedAssetRefs,
    "activatedAssetRefs",
  );
  if (
    input.planId.trim().length === 0 ||
    !SHA256.test(input.artifactVerificationDigest) ||
    !SHA256.test(input.applyResultDigest) ||
    !Number.isInteger(input.conflictCount) ||
    input.conflictCount < 0
  ) {
    invalid("The builder activation provenance is invalid.");
  }
  const approved = new Set(input.approval.selectedAssetRefs);
  if (
    fetchedAssetRefs.length !== approved.size ||
    fetchedAssetRefs.some((ref) => !approved.has(ref)) ||
    activatedAssetRefs.some((ref) => !approved.has(ref))
  ) {
    throw new ShapeError(
      "E_CONFLICT",
      "Activation provenance must remain within the exact human-approved selection.",
    );
  }
  const provenance: BuilderActivationProvenance = {
    schemaVersion: "shape.builder-activation-provenance.v1",
    requestDigest: input.discovery.requestDigest,
    intentDigest: input.discovery.intentDigest,
    discoveryId: input.discovery.discoveryId,
    selectionId: input.approval.selectionId,
    planApprovalId: input.planApproval.approvalId,
    planId: input.planId,
    artifactVerificationDigest: input.artifactVerificationDigest,
    applyResultDigest: input.applyResultDigest,
    selectedAssetRefs: input.approval.selectedAssetRefs,
    fetchedAssetRefs,
    activatedAssetRefs,
    conflictCount: input.conflictCount,
    rawPromptStored: false,
    rawRegistryResponseStored: false,
    customerIdentifiersIncluded: false,
  };
  assertBoundary(provenance);
  return provenance;
}
