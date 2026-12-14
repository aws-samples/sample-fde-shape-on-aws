import { mkdir, readFile } from "node:fs/promises";
import { basename, dirname } from "node:path";

import {
  applyActivation,
  type ApplyActivationOptions,
} from "../apply/index.js";
import { assetRef, validateAssetSemantics } from "../asset/index.js";
import {
  assertApprovedBuilderPlan,
  assertApprovedBuilderSelection,
  createBuilderActivationProvenance,
  verifyPresentedRegistryCandidates,
  type BuilderDiscoveryReceipt,
  type BuilderPlanApproval,
  type BuilderSelectionApproval,
  type BuilderUseCaseIntent,
} from "../builder/index.js";
import { sha256Bytes, sha256Canonical } from "../digest/index.js";
import { ShapeError } from "../errors.js";
import {
  artifactResourceLimits,
  assertArtifactLimit,
  type ArtifactResourceLimits,
} from "../limits.js";
import {
  inspectCustomer,
  type InspectCustomerOptions,
} from "../inspect/index.js";
import { loadManifest } from "../manifest/index.js";
import { resolveInsideWithoutSymlinks } from "../paths.js";
import { planActivation } from "../plan/index.js";
import {
  bindPortfolioAsset,
  buildArtifactBundle,
  extractArtifactBundle,
  type ArtifactBundle,
  type PreparedPortfolioAsset,
  type ShapeAssetTemplate,
} from "../portfolio/index.js";
import {
  preparePromotion,
  type PreparePromotionOptions,
} from "../promote/index.js";
import {
  executeVerifiedProof,
  type ExecuteVerifiedProofOptions,
  type GateRegistry,
} from "../proof/index.js";
import type { ApprovedRegistryRecord } from "../registry/adapter.js";
import {
  type ExactS3ArtifactReference,
  type ResolvedS3Artifact,
} from "../registry/artifacts.js";
import { parseRegistryDescription } from "../registry/serialization.js";
import { loadShapeSchemas } from "../schema/index.js";
import type {
  ActivationMode,
  ActivationRecipe,
  SelectedAsset,
  ShapeAsset,
} from "../types/index.js";
import { assertWorkflowRequest } from "./dispatch.js";

export * from "./publication.js";
export * from "./dispatch.js";

const EXACT_REF =
  /^[a-z][a-z0-9.-]{1,126}[a-z0-9]@(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?$/;

/** Trusted service adapters call Agent Registry; the workflow never ranks or searches a catalog. */
export interface WorkflowRegistryPort {
  getApprovedRecord(assetRef: string): Promise<ApprovedRegistryRecord>;
}

export interface WorkflowArtifactPort {
  getArtifact(reference: ExactS3ArtifactReference): Promise<ResolvedS3Artifact>;
  /** Optional host-installed transformation; never accepted as workflow request data. */
  transformRecipe?(input: {
    recipe: ActivationRecipe;
    selectedAssets: readonly SelectedAsset[];
  }): ActivationRecipe | Promise<ActivationRecipe>;
}

export interface ResolveSelectionWorkflowInput {
  intent: BuilderUseCaseIntent;
  offeredAssetRefs: string[];
  rootAssetRef: string;
}

function invalid(message: string): never {
  throw new ShapeError("E_SCHEMA_INVALID", message);
}

function parseObjectJson(value: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    invalid("Workflow metadata must contain valid JSON.");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    invalid("Workflow metadata must contain a JSON object.");
  return parsed as Record<string, unknown>;
}

function exactRefParts(ref: string): { name: string; version: string } {
  if (typeof ref !== "string" || !EXACT_REF.test(ref))
    invalid("Workflow assets require exact version references.");
  const separator = ref.lastIndexOf("@");
  return {
    name: `shape.${ref.slice(0, separator)}`,
    version: ref.slice(separator + 1),
  };
}

function assertExactApprovedRecord(
  ref: string,
  record: ApprovedRegistryRecord,
): void {
  const exact = exactRefParts(ref);
  if (
    record === null ||
    typeof record !== "object" ||
    record.status !== "APPROVED" ||
    record.name !== exact.name ||
    record.recordVersion !== exact.version ||
    typeof record.recordId !== "string" ||
    !record.recordId ||
    record.descriptors === null ||
    typeof record.descriptors !== "object"
  ) {
    throw new ShapeError(
      "E_CONFLICT",
      "Registry did not return the exact approved workflow asset.",
    );
  }
  const descriptorNames: Record<string, string> = {
    AGENT: "a2aAgentCard",
    MCP: "mcpServer",
    SKILL: "agentSkillsDefinition",
    CUSTOM: "custom",
  };
  const descriptor = descriptorNames[record.recordType];
  if (
    !descriptor ||
    !Object.hasOwn(record.descriptors, descriptor) ||
    typeof record.descriptors[descriptor as keyof typeof record.descriptors] !==
      "object" ||
    record.descriptors[descriptor as keyof typeof record.descriptors] === null
  )
    invalid(
      "Approved workflow records require their declared Registry descriptor.",
    );
}

function artifactReference(
  record: ApprovedRegistryRecord,
): ExactS3ArtifactReference {
  let metadata;
  try {
    metadata =
      typeof record.description !== "string"
        ? undefined
        : parseRegistryDescription(record.description);
  } catch (error) {
    if (error instanceof ShapeError) throw error;
    invalid("Approved workflow artifact metadata is malformed.");
  }
  if (!metadata)
    invalid("Approved workflow records require immutable artifact metadata.");
  return metadata.artifact;
}

function recordDependencies(record: ApprovedRegistryRecord): string[] {
  if (record.recordType !== "CUSTOM") return [];
  const data = record.descriptors.custom?.data;
  if (typeof data !== "string")
    invalid("CUSTOM workflow dependency metadata is missing.");
  const envelope = parseObjectJson(data);
  if (
    envelope.version !== record.recordVersion ||
    !Array.isArray(envelope.dependencies) ||
    !envelope.dependencies.every(
      (ref): ref is string => typeof ref === "string",
    )
  ) {
    invalid("Registry asset dependency metadata is invalid.");
  }
  const dependencies = [...envelope.dependencies];
  if (new Set(dependencies).size !== dependencies.length)
    invalid("Workflow dependency references must not contain duplicates.");
  dependencies.forEach(exactRefParts);
  return dependencies.sort();
}

/** Resolve only the human/agent-chosen root and its declared exact dependencies. No bytes or approvals. */
export async function resolveSelectionWorkflow(
  input: ResolveSelectionWorkflowInput,
  ports: WorkflowRegistryPort,
) {
  assertWorkflowRequest("resolve-selection", input);
  input = structuredClone(input);
  if (
    !Array.isArray(input.offeredAssetRefs) ||
    input.offeredAssetRefs.length === 0 ||
    new Set(input.offeredAssetRefs).size !== input.offeredAssetRefs.length
  ) {
    invalid("Workflow offered references must be a nonempty unique list.");
  }
  input.offeredAssetRefs.forEach(exactRefParts);
  exactRefParts(input.rootAssetRef);
  if (!input.offeredAssetRefs.includes(input.rootAssetRef))
    throw new ShapeError(
      "E_CONFLICT",
      "The workflow root was not offered by Registry discovery.",
    );
  const active = new Set<string>();
  const records = new Map<string, ApprovedRegistryRecord>();
  async function visit(ref: string): Promise<void> {
    if (active.has(ref))
      throw new ShapeError(
        "E_CONFLICT",
        "Workflow dependency metadata contains a cycle.",
      );
    if (records.has(ref)) return;
    if (records.size + active.size >= 1000)
      invalid("Workflow composition exceeds its bounded asset limit.");
    active.add(ref);
    const record = await ports.getApprovedRecord(ref);
    assertExactApprovedRecord(ref, record);
    artifactReference(record);
    for (const dependency of recordDependencies(record))
      await visit(dependency);
    active.delete(ref);
    records.set(ref, record);
  }
  await visit(input.rootAssetRef);
  const selectedAssetRefs = [...records.keys()].sort();
  const discovery = verifyPresentedRegistryCandidates({
    intent: input.intent,
    candidates: selectedAssetRefs.map((ref) => ({
      assetRef: ref,
      record: records.get(ref)!,
      matchedOn: [
        input.offeredAssetRefs.includes(ref)
          ? "Returned by the actual Registry discovery and chosen for workflow review."
          : "Resolved through Registry as an exact declared dependency of the chosen root.",
      ],
    })),
  });
  return {
    rootAssetRef: input.rootAssetRef,
    selectedAssetRefs,
    discovery,
    // Service-only source observations. Public CLI/MCP adapters emit the sanitized receipt, not these locators.
    records: selectedAssetRefs.map((ref) => records.get(ref)!),
  };
}

export interface PrepareActivationWorkflowInput {
  discovery: BuilderDiscoveryReceipt;
  selectionApproval: BuilderSelectionApproval;
  repoRoot: string;
  artifactsRoot: string;
  inspection: Omit<InspectCustomerOptions, "repoRoot">;
  recipe?: ActivationRecipe;
  recipeSource?: { assetRef: string; path: string };
  assetTemplatePaths?: Record<string, string>;
  mode: ActivationMode;
  inputs?: Record<string, string>;
}

export function workflowArtifactVerificationDigest(
  selectedAssets: SelectedAsset[],
): string {
  return sha256Canonical(
    selectedAssets
      .map(({ asset }) => ({ assetRef: assetRef(asset), source: asset.source }))
      .sort((left, right) => left.assetRef.localeCompare(right.assetRef)),
  );
}

async function assetFromVerifiedBundle(
  ref: string,
  record: ApprovedRegistryRecord,
  reference: ExactS3ArtifactReference,
  artifactRoot: string,
  bundle: ArtifactBundle,
  templatePath: string,
): Promise<ShapeAsset> {
  let asset: ShapeAsset;
  if (record.recordType === "CUSTOM") {
    const data = record.descriptors.custom?.data;
    if (typeof data !== "string")
      invalid("CUSTOM workflow assets require their Registry descriptor.");
    asset = parseObjectJson(data) as unknown as ShapeAsset;
  } else {
    const template = parseObjectJson(
      await readFile(
        await resolveInsideWithoutSymlinks(artifactRoot, templatePath),
        "utf8",
      ),
    ) as unknown as ShapeAssetTemplate;
    const prepared: PreparedPortfolioAsset = {
      directory: ".",
      template,
      assetRef: ref,
      bundle,
      bytes: new Uint8Array(),
      digest: reference.digest,
    };
    asset = bindPortfolioAsset(prepared, reference);
  }
  const schemas = await loadShapeSchemas();
  if (!schemas.validate("shape.asset.v1", asset).valid)
    invalid(
      "The verified workflow asset envelope does not satisfy the SHAPE contract.",
    );
  validateAssetSemantics(asset);
  if (
    assetRef(asset) !== ref ||
    asset.recordType !== record.recordType ||
    asset.publicationState !== "PUBLISHED" ||
    asset.source.digest !== reference.digest
  ) {
    throw new ShapeError(
      "E_CONFLICT",
      "Verified workflow asset metadata differs from its approved record.",
    );
  }
  const resolved = new URL(asset.source.uri);
  if (
    resolved.protocol !== "s3:" ||
    resolved.hostname !== reference.bucket ||
    decodeURIComponent(resolved.pathname.slice(1)) !== reference.key ||
    resolved.searchParams.get("versionId") !== reference.versionId ||
    asset.source.immutableRef !== `versionId:${reference.versionId}`
  ) {
    throw new ShapeError(
      "E_CONFLICT",
      "Workflow asset envelope and approved artifact locator disagree.",
    );
  }
  return asset;
}

/** After exact selection approval: refresh metadata, fetch verified bytes and compose inspect + plan. Never apply. */
export async function prepareActivationWorkflow(
  input: PrepareActivationWorkflowInput,
  ports: WorkflowRegistryPort & WorkflowArtifactPort,
  configuredLimits: Partial<ArtifactResourceLimits> = {},
) {
  const limits = artifactResourceLimits(configuredLimits);
  assertWorkflowRequest("prepare-activation", input);
  input = structuredClone(input);
  assertApprovedBuilderSelection(input.discovery, input.selectionApproval);
  if (input.mode !== input.selectionApproval.mode)
    throw new ShapeError(
      "E_CONFLICT",
      "Workflow mode differs from the approved selection.",
    );
  if ((input.recipe === undefined) === (input.recipeSource === undefined))
    invalid(
      "Supply exactly one workflow recipe or a recipe path within an approved artifact.",
    );
  const artifactsRoot = await resolveInsideWithoutSymlinks(
    dirname(input.artifactsRoot),
    basename(input.artifactsRoot),
    { allowMissing: true },
  );
  await mkdir(artifactsRoot).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  await resolveInsideWithoutSymlinks(artifactsRoot, ".");
  const selectedRefs = input.selectionApproval.selectedAssetRefs;
  const observations = [];
  // Complete refresh is validated before the first artifact read.
  for (const ref of selectedRefs) {
    const record = await ports.getApprovedRecord(ref);
    assertExactApprovedRecord(ref, record);
    const reference = artifactReference(record);
    const candidate = input.discovery.candidates.find(
      (entry) => entry.assetRef === ref,
    );
    if (!candidate || reference.digest !== candidate.artifactDigest)
      throw new ShapeError(
        "E_CONFLICT",
        "Registry artifact metadata changed after selection approval.",
      );
    if (
      recordDependencies(record).some(
        (dependency) => !selectedRefs.includes(dependency),
      )
    )
      throw new ShapeError(
        "E_CONFLICT",
        "The approved selection omits an exact declared dependency.",
      );
    observations.push({ ref, record, reference });
  }
  const selectedAssets: SelectedAsset[] = [];
  for (const { ref, record, reference } of observations) {
    const artifact = await ports.getArtifact(reference);
    assertArtifactLimit(
      artifact.bytes.length,
      limits.maxArtifactBytes,
      "Serialized bundle bytes",
    );
    if (
      artifact.bucket !== reference.bucket ||
      artifact.key !== reference.key ||
      artifact.versionId !== reference.versionId ||
      artifact.digest !== reference.digest ||
      sha256Bytes(artifact.bytes) !== reference.digest
    ) {
      throw new ShapeError(
        "E_DIGEST_MISMATCH",
        "Artifact adapter returned different immutable bytes or identity.",
      );
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(artifact.bytes);
    } catch {
      invalid("Workflow artifacts require valid UTF-8 bundle bytes.");
    }
    const bundle = parseObjectJson(text) as unknown as ArtifactBundle;
    const artifactRoot = await resolveInsideWithoutSymlinks(
      artifactsRoot,
      ref.replaceAll(/[^a-zA-Z0-9._-]/g, "_"),
      { allowMissing: true },
    );
    await extractArtifactBundle(bundle, artifactRoot, limits);
    if (
      (await buildArtifactBundle(artifactRoot, limits)).digest !==
      reference.digest
    )
      throw new ShapeError(
        "E_DIGEST_MISMATCH",
        "Extracted workflow artifacts differ from their approved digest.",
      );
    const asset = await assetFromVerifiedBundle(
      ref,
      record,
      reference,
      artifactRoot,
      bundle,
      input.assetTemplatePaths?.[ref] ?? "asset-template.json",
    );
    if (
      asset.dependencies.some(
        (dependency) => !selectedRefs.includes(dependency),
      )
    )
      throw new ShapeError(
        "E_CONFLICT",
        "Verified artifact metadata requires an unapproved dependency.",
      );
    selectedAssets.push({ asset, artifactRoot, explicitlySelected: true });
  }
  let recipe = input.recipe;
  if (input.recipeSource) {
    const source = selectedAssets.find(
      (entry) => assetRef(entry.asset) === input.recipeSource!.assetRef,
    );
    if (!source)
      throw new ShapeError(
        "E_CONFLICT",
        "Workflow recipe source was not approved.",
      );
    recipe = parseObjectJson(
      await readFile(
        await resolveInsideWithoutSymlinks(
          source.artifactRoot,
          input.recipeSource.path,
        ),
        "utf8",
      ),
    ) as unknown as ActivationRecipe;
  }
  if (recipe && ports.transformRecipe) {
    recipe = await ports.transformRecipe({
      recipe: structuredClone(recipe),
      selectedAssets: structuredClone(selectedAssets),
    });
  }
  if (
    !recipe ||
    !(await loadShapeSchemas()).validate("shape.activation-recipe.v1", recipe)
      .valid
  )
    invalid("Workflow recipe does not satisfy the activation recipe contract.");
  const baseline = inspectCustomer({
    repoRoot: input.repoRoot,
    ...input.inspection,
  });
  const plan = await planActivation({
    repoRoot: input.repoRoot,
    baseline,
    selectedAssets,
    recipe,
    mode: input.mode,
    ...(input.inputs ? { inputs: input.inputs } : {}),
  });
  return {
    baseline,
    plan,
    recipe,
    selectedAssets,
    artifactVerificationDigest:
      workflowArtifactVerificationDigest(selectedAssets),
  };
}

export interface ActivateWorkflowInput extends Omit<
  ApplyActivationOptions,
  "executionMode" | "force"
> {
  discovery: BuilderDiscoveryReceipt;
  selectionApproval: BuilderSelectionApproval;
  planApproval: BuilderPlanApproval;
  artifactVerificationDigest: string;
}

/** Apply exactly the reviewed plan through the existing transactional primitive, then bind provenance. */
export async function activateWorkflow(
  input: ActivateWorkflowInput,
  configuredLimits: Partial<ArtifactResourceLimits> = {},
) {
  assertWorkflowRequest("activate", input);
  input = structuredClone(input);
  if (Object.hasOwn(input, "force") || Object.hasOwn(input, "executionMode"))
    invalid(
      "Automated workflow activation does not accept force or authority overrides.",
    );
  assertApprovedBuilderSelection(input.discovery, input.selectionApproval);
  assertApprovedBuilderPlan(
    input.selectionApproval,
    input.plan,
    input.planApproval,
  );
  const schemas = await loadShapeSchemas();
  const fetchedRefs: string[] = [];
  for (const selected of input.selectedAssets) {
    if (
      selected === null ||
      typeof selected !== "object" ||
      !schemas.validate("shape.asset.v1", selected.asset).valid ||
      typeof selected.artifactRoot !== "string" ||
      selected.artifactRoot.trim().length === 0
    )
      invalid(
        "Workflow activation requires verified selected asset envelopes and local roots.",
      );
    const ref = assetRef(selected.asset);
    const candidate = input.discovery.candidates.find(
      (entry) => entry.assetRef === ref,
    );
    if (
      !input.selectionApproval.selectedAssetRefs.includes(ref) ||
      !candidate ||
      candidate.artifactDigest !== selected.asset.source.digest
    )
      throw new ShapeError(
        "E_CONFLICT",
        "Workflow bytes no longer match the exact approved Registry selection.",
      );
    fetchedRefs.push(ref);
  }
  if (
    new Set(fetchedRefs).size !== fetchedRefs.length ||
    fetchedRefs.length !== input.selectionApproval.selectedAssetRefs.length ||
    input.plan.mode !== input.selectionApproval.mode ||
    !schemas.validate("shape.activation-recipe.v1", input.recipe).valid ||
    input.plan.recipeRef !== `${input.recipe.recipeId}@${input.recipe.version}`
  )
    throw new ShapeError(
      "E_CONFLICT",
      "Workflow activation assets, mode or recipe differ from the approved plan.",
    );
  if (
    !Number.isFinite(Date.parse(input.activatedAt)) ||
    Date.parse(input.activatedAt) < Date.parse(input.planApproval.approvedAt) ||
    input.artifactVerificationDigest !==
      workflowArtifactVerificationDigest(input.selectedAssets)
  ) {
    throw new ShapeError(
      "E_CONFLICT",
      "Workflow activation time or verified artifact binding differs from approval.",
    );
  }
  const applyResult = await applyActivation(
    {
      repoRoot: input.repoRoot,
      plan: input.plan,
      recipe: input.recipe,
      selectedAssets: input.selectedAssets,
      confirm: input.confirm,
      activatedAt: input.activatedAt,
      actorAlias: input.actorAlias,
      executionMode: "AUTOMATION",
    },
    configuredLimits,
  );
  const manifest = await loadManifest(input.repoRoot);
  const activatedAssetRefs = manifest.entries
    .filter(
      (entry) =>
        entry.planId === input.plan.planId && entry.state !== "CONFLICT_STAGED",
    )
    .map((entry) => entry.assetRef);
  const provenance = createBuilderActivationProvenance({
    discovery: input.discovery,
    approval: input.selectionApproval,
    planApproval: input.planApproval,
    planId: input.plan.planId,
    artifactVerificationDigest: input.artifactVerificationDigest,
    applyResultDigest: sha256Canonical(applyResult),
    fetchedAssetRefs: fetchedRefs,
    activatedAssetRefs: [...new Set(activatedAssetRefs)],
    conflictCount: applyResult.staged.length,
  });
  return { applyResult, provenance };
}

/** Read only actual installed manifest entries; decision text is limited to their declared target paths. */
export async function inspectActivationWorkflow(input: {
  repoRoot: string;
  planId: string;
}) {
  assertWorkflowRequest("inspect-activation", input);
  const entries = (await loadManifest(input.repoRoot)).entries.filter(
    (entry) => entry.planId === input.planId,
  );
  const decisionRecords = [];
  for (const entry of entries) {
    if (
      !entry.assetRef.startsWith("decision-record.") ||
      entry.state === "CONFLICT_STAGED"
    )
      continue;
    for (const path of entry.targetPaths) {
      if (!/\.(md|json|txt)$/i.test(path)) continue;
      const content = await readFile(
        await resolveInsideWithoutSymlinks(input.repoRoot, path),
        "utf8",
      );
      decisionRecords.push({ assetRef: entry.assetRef, path, content });
    }
  }
  return {
    planId: input.planId,
    entries,
    decisionRecords,
    writtenFileCount: [
      ...new Set(
        entries
          .filter((entry) => entry.state !== "CONFLICT_STAGED")
          .flatMap((entry) => entry.targetPaths),
      ),
    ].length,
    stagedFileCount: [
      ...new Set(
        entries
          .filter((entry) => entry.state === "CONFLICT_STAGED")
          .flatMap((entry) => entry.targetPaths),
      ),
    ].length,
    overwrittenFileCount: 0 as const,
  };
}

/** Native execution is provided by installed trusted gates; client-supplied PASS values are never accepted. */
export async function executeProofWorkflow(
  input: ExecuteVerifiedProofOptions,
  gates: GateRegistry,
) {
  assertWorkflowRequest("verify", input);
  return executeVerifiedProof(input, gates);
}

/** Prepare an allowlisted permitted-source candidate without publishing or inventing disclosure permission. */
export async function prepareContributionWorkflow(
  input: PreparePromotionOptions,
  configuredLimits: Partial<ArtifactResourceLimits> = {},
) {
  assertWorkflowRequest("prepare-contribution", input);
  if (
    input.reproduction !== "PARTNER_OWNED" &&
    input.reproduction !== "SYNTHETIC"
  )
    invalid(
      "Contribution preparation requires explicitly permitted source provenance.",
    );
  if (input.scope !== "REUSABLE" && input.scope !== "CUSTOMER_SPECIFIC")
    invalid(
      "Contribution preparation requires an explicit known disclosure scope.",
    );
  if (input.scope === "CUSTOMER_SPECIFIC")
    throw new ShapeError(
      "E_CUSTOMER_SPECIFIC",
      "Customer-specific material cannot be prepared for partner publication.",
    );
  const candidate = await preparePromotion(input);
  const candidateRoot = await resolveInsideWithoutSymlinks(
    input.repoRoot,
    input.candidateDir,
  );
  const packageBinding = await buildArtifactBundle(
    candidateRoot,
    configuredLimits,
  );
  return { candidate, packageDigest: packageBinding.digest };
}
