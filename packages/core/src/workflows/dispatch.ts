import { ShapeError } from "../errors.js";
import { assertNoCredentials } from "../privacy/index.js";
import type { ArtifactResourceLimits } from "../limits.js";
import type {
  ExecuteVerifiedProofOptions,
  GateRegistry,
} from "../proof/index.js";
import type { PreparePromotionOptions } from "../promote/index.js";
import {
  activateWorkflow,
  executeProofWorkflow,
  inspectActivationWorkflow,
  prepareActivationWorkflow,
  prepareContributionWorkflow,
  resolveSelectionWorkflow,
  type ActivateWorkflowInput,
  type PrepareActivationWorkflowInput,
  type ResolveSelectionWorkflowInput,
  type WorkflowArtifactPort,
  type WorkflowRegistryPort,
} from "./index.js";
import {
  approveContributionWorkflow,
  reviewContributionWorkflow,
  submitContributionWorkflow,
  type ContributionWorkflowInput,
  type ContributionWorkflowPorts,
} from "./publication.js";

/** One maintained description set is shared by CLI, API and coding-agent adapters. */
export const workflowOperations = [
  {
    operation: "resolve-selection",
    name: "shape_workflow_resolve_selection",
    description:
      "After actual Agent Registry discovery, resolve a chosen offered root and exact declared dependencies through approved Registry metadata. Return a sanitized selection receipt for review; do not search, download artifacts, approve selection or modify customer files.",
  },
  {
    operation: "prepare-activation",
    name: "shape_workflow_prepare_activation",
    description:
      "After explicit exact selection approval, refresh approved Registry records, fetch and verify immutable artifacts, inspect the allowlisted customer baseline and produce a dry-run activation plan. A separate plan approval and activation are required before customer files are changed.",
  },
  {
    operation: "activate",
    name: "shape_workflow_activate",
    description:
      "After exact selection and plan approvals, apply the reviewed activation plan through the transactional SHAPE primitive and return actual file changes plus activation provenance. Preserve existing customer content and stage conflicts; never accept unreviewed force-overwrite instructions.",
  },
  {
    operation: "inspect-activation",
    name: "shape_workflow_inspect_activation",
    description:
      "Read the actual local activation manifest for a plan, installed and conflict-staged file counts, and decision-rationale text only from declared installed decision-record paths. This is read-only and does not infer execution, approval or proof from an absent activation.",
  },
  {
    operation: "verify",
    name: "shape_workflow_verify",
    description:
      "Execute the declared proof gates through the host-installed trusted gate registry and retain verified evidence for the activated plan. Do not accept client-supplied PASS results or substitute planning, installation or a status assertion for actual gate execution.",
  },
  {
    operation: "prepare-contribution",
    name: "shape_workflow_prepare_contribution",
    description:
      "Prepare a reusable contribution from explicitly allowlisted partner-owned or permitted reproduced sources, preserving disclosure constraints, attribution and decision rationale. Bind the exact candidate package for review; do not submit to Agent Registry or approve publication.",
  },
  {
    operation: "submit-contribution",
    name: "shape_workflow_submit_contribution",
    description:
      "After a trusted operator explicitly approves the immutable contribution preview, delegate artifact publication and record submission to the installed Agent Registry publisher adapter. Return actual service results without manufacturing approval or making a submitted asset discoverable.",
  },
  {
    operation: "review-contribution",
    name: "shape_workflow_review_contribution",
    description:
      "Bind the contribution package and delegate read-only record, artifact and decision review to the installed authorized Agent Registry adapter. Return actual service state; do not change Registry approval, substitute local review state or publish a record.",
  },
  {
    operation: "approve-contribution",
    name: "shape_workflow_approve_contribution",
    description:
      "After an authorized curator explicitly approves the exact immutable contribution preview, delegate the approval transition to Agent Registry. Return the real service result; do not invent status, bypass Registry permissions or treat submission as curator approval.",
  },
] as const;

export type WorkflowOperation =
  (typeof workflowOperations)[number]["operation"];

export interface WorkflowOperationInputMap {
  "resolve-selection": ResolveSelectionWorkflowInput;
  "prepare-activation": PrepareActivationWorkflowInput;
  activate: ActivateWorkflowInput;
  "inspect-activation": Parameters<typeof inspectActivationWorkflow>[0];
  verify: ExecuteVerifiedProofOptions;
  "prepare-contribution": PreparePromotionOptions;
  "submit-contribution": ContributionWorkflowInput;
  "review-contribution": ContributionWorkflowInput;
  "approve-contribution": ContributionWorkflowInput;
}

export interface WorkflowOperationResultMap {
  "resolve-selection": Awaited<ReturnType<typeof resolveSelectionWorkflow>>;
  "prepare-activation": Awaited<ReturnType<typeof prepareActivationWorkflow>>;
  activate: Awaited<ReturnType<typeof activateWorkflow>>;
  "inspect-activation": Awaited<ReturnType<typeof inspectActivationWorkflow>>;
  verify: Awaited<ReturnType<typeof executeProofWorkflow>>;
  "prepare-contribution": Awaited<
    ReturnType<typeof prepareContributionWorkflow>
  >;
  "submit-contribution": unknown;
  "review-contribution": unknown;
  "approve-contribution": unknown;
}

/** Callbacks are installed by trusted host code, not loaded from a workflow request. */
export interface WorkflowContext {
  readonly artifactLimits?: Partial<ArtifactResourceLimits>;
  readonly ports?: Partial<WorkflowRegistryPort & WorkflowArtifactPort>;
  readonly gateRegistry?: GateRegistry;
  readonly publicationPorts?: ContributionWorkflowPorts<unknown>;
  readonly requestApproval?: ContributionWorkflowPorts<unknown>["requestApproval"];
}

const requestKeys: Record<WorkflowOperation, readonly string[]> = {
  "resolve-selection": ["intent", "offeredAssetRefs", "rootAssetRef"],
  "prepare-activation": [
    "discovery",
    "selectionApproval",
    "repoRoot",
    "artifactsRoot",
    "inspection",
    "recipe",
    "recipeSource",
    "assetTemplatePaths",
    "mode",
    "inputs",
  ],
  activate: [
    "discovery",
    "selectionApproval",
    "planApproval",
    "artifactVerificationDigest",
    "repoRoot",
    "plan",
    "recipe",
    "selectedAssets",
    "confirm",
    "activatedAt",
    "actorAlias",
  ],
  "inspect-activation": ["repoRoot", "planId"],
  verify: [
    "repoRoot",
    "assetRef",
    "planId",
    "runId",
    "podAlias",
    "engagementRef",
    "assessedAt",
    "overlayPaths",
    "adaptationRef",
    "gates",
  ],
  "prepare-contribution": [
    "repoRoot",
    "candidateDir",
    "asset",
    "proposedVersion",
    "sourcePaths",
    "preparedAt",
    "preparedByAlias",
    "reproduction",
    "syntheticRoot",
    "scope",
    "catalogAssets",
  ],
  "submit-contribution": ["packageDigest", "preview"],
  "review-contribution": ["packageDigest", "preview"],
  "approve-contribution": ["packageDigest", "preview"],
};

interface RequestStructure {
  strings?: readonly string[];
  objects?: readonly string[];
  arrays?: readonly string[];
}

const requiredStructure: Record<WorkflowOperation, RequestStructure> = {
  "resolve-selection": {
    strings: ["rootAssetRef"],
    objects: ["intent"],
    arrays: ["offeredAssetRefs"],
  },
  "prepare-activation": {
    strings: ["repoRoot", "artifactsRoot", "mode"],
    objects: ["discovery", "selectionApproval", "inspection"],
  },
  activate: {
    strings: [
      "repoRoot",
      "activatedAt",
      "actorAlias",
      "artifactVerificationDigest",
    ],
    objects: [
      "discovery",
      "selectionApproval",
      "planApproval",
      "plan",
      "recipe",
    ],
    arrays: ["selectedAssets"],
  },
  "inspect-activation": { strings: ["repoRoot", "planId"] },
  verify: {
    strings: [
      "repoRoot",
      "assetRef",
      "planId",
      "runId",
      "podAlias",
      "engagementRef",
      "assessedAt",
    ],
    arrays: ["gates"],
  },
  "prepare-contribution": {
    strings: [
      "repoRoot",
      "candidateDir",
      "proposedVersion",
      "preparedAt",
      "preparedByAlias",
      "reproduction",
      "scope",
    ],
    objects: ["asset"],
    arrays: ["sourcePaths"],
  },
  "submit-contribution": { strings: ["packageDigest"] },
  "review-contribution": { strings: ["packageDigest"] },
  "approve-contribution": { strings: ["packageDigest"] },
};

/** Transport-independent boundary; credentials and authority never come from a caller request. */
export function assertWorkflowRequest(
  operation: WorkflowOperation,
  input: unknown,
): void {
  if (
    !Object.hasOwn(requestKeys, operation) ||
    input === null ||
    typeof input !== "object" ||
    Array.isArray(input)
  )
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "Workflow requests require a known operation and an object.",
    );
  try {
    assertNoCredentials(input);
  } catch {
    throw new ShapeError(
      "E_BOUNDARY_VIOLATION",
      "Workflow requests cannot contain credentials.",
    );
  }
  if (Object.keys(input).some((key) => !requestKeys[operation].includes(key)))
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "Workflow request contains an unsupported or authority-bearing field.",
    );
  const fields = input as Record<string, unknown>;
  const structure = requiredStructure[operation];
  for (const key of structure.strings ?? []) {
    if (typeof fields[key] !== "string" || fields[key].trim().length === 0)
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        `Workflow field ${key} requires a nonempty string.`,
      );
  }
  for (const key of structure.objects ?? []) {
    if (
      fields[key] === null ||
      typeof fields[key] !== "object" ||
      Array.isArray(fields[key])
    )
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        `Workflow field ${key} requires an object.`,
      );
  }
  for (const key of structure.arrays ?? []) {
    if (!Array.isArray(fields[key]) || fields[key].length === 0)
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        `Workflow field ${key} requires a nonempty list.`,
      );
  }
  if (
    operation.endsWith("-contribution") &&
    operation !== "prepare-contribution"
  ) {
    if (!Object.hasOwn(fields, "preview") || fields["preview"] === undefined)
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "Contribution operations require an exact explicit preview.",
      );
  }
  if (operation === "activate" && fields["confirm"] !== true)
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "Workflow activation requires explicit confirmation.",
    );
}

function missingPort(message: string): never {
  throw new ShapeError("E_CONFLICT", message);
}

function registryPort(context: WorkflowContext): WorkflowRegistryPort {
  if (typeof context.ports?.getApprovedRecord !== "function")
    missingPort(
      "This workflow requires an installed trusted Agent Registry adapter.",
    );
  return context.ports as WorkflowRegistryPort;
}

function publicationPorts(
  context: WorkflowContext,
): ContributionWorkflowPorts<unknown> {
  if (
    typeof context.publicationPorts?.readPackageDigest !== "function" ||
    typeof context.publicationPorts.execute !== "function"
  )
    missingPort(
      "This workflow requires an installed trusted publication adapter.",
    );
  return {
    ...context.publicationPorts,
    ...(context.requestApproval
      ? { requestApproval: context.requestApproval }
      : {}),
  };
}

/** Shared deterministic dispatch: adapters validate transport schemas and install authority-bound ports. */
export async function runWorkflowOperation<Operation extends WorkflowOperation>(
  operation: Operation,
  input: WorkflowOperationInputMap[Operation],
  context: WorkflowContext = {},
): Promise<WorkflowOperationResultMap[Operation]> {
  assertWorkflowRequest(operation, input);
  let result: unknown;
  switch (operation) {
    case "resolve-selection":
      result = await resolveSelectionWorkflow(
        input as ResolveSelectionWorkflowInput,
        registryPort(context),
      );
      break;
    case "prepare-activation":
      if (typeof context.ports?.getArtifact !== "function")
        missingPort(
          "Activation preparation requires an installed immutable artifact adapter.",
        );
      result = await prepareActivationWorkflow(
        input as PrepareActivationWorkflowInput,
        {
          getApprovedRecord: (ref) =>
            registryPort(context).getApprovedRecord(ref),
          getArtifact: (reference) => context.ports!.getArtifact!(reference),
          ...(context.ports.transformRecipe
            ? {
                transformRecipe: (transformInput) =>
                  context.ports!.transformRecipe!(transformInput),
              }
            : {}),
        },
        context.artifactLimits,
      );
      break;
    case "activate":
      result = await activateWorkflow(
        input as ActivateWorkflowInput,
        context.artifactLimits,
      );
      break;
    case "inspect-activation":
      result = await inspectActivationWorkflow(
        input as WorkflowOperationInputMap["inspect-activation"],
      );
      break;
    case "verify":
      if (!context.gateRegistry)
        missingPort(
          "Verification requires an installed trusted proof gate registry.",
        );
      result = await executeProofWorkflow(
        input as ExecuteVerifiedProofOptions,
        context.gateRegistry,
      );
      break;
    case "prepare-contribution":
      result = await prepareContributionWorkflow(
        input as PreparePromotionOptions,
        context.artifactLimits,
      );
      break;
    case "submit-contribution":
      result = await submitContributionWorkflow(
        input as ContributionWorkflowInput,
        publicationPorts(context),
      );
      break;
    case "review-contribution":
      result = await reviewContributionWorkflow(
        input as ContributionWorkflowInput,
        publicationPorts(context),
      );
      break;
    case "approve-contribution":
      result = await approveContributionWorkflow(
        input as ContributionWorkflowInput,
        publicationPorts(context),
      );
      break;
    default:
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "Unknown maintained workflow operation.",
      );
  }
  return result as WorkflowOperationResultMap[Operation];
}
