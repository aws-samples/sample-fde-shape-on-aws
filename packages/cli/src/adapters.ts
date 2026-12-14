import {
  approveBuilderPlan,
  approveBuilderSelection,
  applyActivation,
  assetRef,
  canonicalizeJson,
  checkUpstream,
  inspectCustomer,
  loadShapeSchemas,
  planActivation,
  preparePromotion,
  recordProof,
  recordAdaptation,
  recoverActivation,
  type RecordAdaptationOptions,
  validateAssetSemantics,
  type ApplyActivationOptions,
  type ApproveBuilderPlanInput,
  type ApproveBuilderSelectionInput,
  type CheckUpstreamOptions,
  type InspectCustomerOptions,
  type PlanActivationOptions,
  type PreparePromotionOptions,
  type RecordProofOptions,
  type ShapeAsset,
} from "@project-shape/core";

export type CliApplyInput = Omit<
  ApplyActivationOptions,
  "executionMode" | "force"
>;

export interface CliApplyContext {
  forceReason?: string;
  interactiveTerminal: boolean;
}

export function executeInspectCommand(input: InspectCustomerOptions): string {
  return canonicalizeJson(inspectCustomer(input));
}

export function executeApproveSelectionCommand(
  input: Omit<ApproveBuilderSelectionInput, "approvalMechanism">,
): string {
  return canonicalizeJson(
    approveBuilderSelection({
      ...input,
      approvalMechanism: "CODING_AGENT_CONFIRMATION",
    }),
  );
}

export function executeApprovePlanCommand(
  input: Omit<ApproveBuilderPlanInput, "approvalMechanism">,
): string {
  return canonicalizeJson(
    approveBuilderPlan({
      ...input,
      approvalMechanism: "CODING_AGENT_CONFIRMATION",
    }),
  );
}

export async function executePlanCommand(
  input: PlanActivationOptions,
): Promise<string> {
  return canonicalizeJson(await planActivation(input));
}

export async function executeApplyCommand(
  input: CliApplyInput,
  context: CliApplyContext = { interactiveTerminal: false },
): Promise<string> {
  if ("force" in input || "executionMode" in input) {
    throw new TypeError(
      "Apply request files cannot set force or executionMode; use the explicit CLI flag.",
    );
  }
  if (context.forceReason && !context.interactiveTerminal) {
    throw new TypeError(
      "The force override is available only from an interactive terminal.",
    );
  }
  return canonicalizeJson(
    await applyActivation({
      ...input,
      executionMode: context.forceReason ? "INTERACTIVE" : "AUTOMATION",
      ...(context.forceReason
        ? {
            force: {
              interactive: true as const,
              reason: context.forceReason,
            },
          }
        : {}),
    }),
  );
}

export async function executeProofCommand(
  input: RecordProofOptions,
): Promise<string> {
  return canonicalizeJson(await recordProof(input));
}

export async function executeAdaptCommand(
  input: RecordAdaptationOptions,
): Promise<string> {
  return canonicalizeJson(await recordAdaptation(input));
}

export async function executeRecoverCommand(
  input: Parameters<typeof recoverActivation>[0],
): Promise<string> {
  await recoverActivation(input);
  return canonicalizeJson({ recovered: true, planId: input.planId });
}

export async function executePromoteCommand(
  input: PreparePromotionOptions,
): Promise<string> {
  return canonicalizeJson(await preparePromotion(input));
}

export async function executeCheckUpstreamCommand(
  input: CheckUpstreamOptions,
): Promise<string> {
  return canonicalizeJson(await checkUpstream(input));
}

export async function executeAssetValidateCommand(
  asset: ShapeAsset,
  contractsDirectory?: string,
): Promise<string> {
  const schemas = await loadShapeSchemas(contractsDirectory);
  const validation = schemas.validate<ShapeAsset>("shape.asset.v1", asset);
  if (!validation.valid) {
    throw new TypeError(
      `Asset contract validation failed: ${canonicalizeJson(validation.diagnostics)}`,
    );
  }
  validateAssetSemantics(asset);
  return canonicalizeJson({
    assetRef: assetRef(asset),
    schemaVersion: asset.schemaVersion,
    valid: true,
  });
}
