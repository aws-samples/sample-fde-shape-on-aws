import {
  approveBuilderSelection,
  approveBuilderPlan,
  applyActivation,
  assertApprovedBuilderPlan,
  assertApprovedBuilderSelection,
  canonicalizeJson,
  checkUpstream,
  inspectCustomer,
  planActivation,
  preparePromotion,
  recordProof,
  verifyPresentedRegistryCandidates,
  type ApplyActivationOptions,
  type ApproveBuilderSelectionInput,
  type BuilderDiscoveryReceipt,
  type BuilderPlanApproval,
  type BuilderSelectionApproval,
  type CheckUpstreamOptions,
  type ApproveBuilderPlanInput,
  type InspectCustomerOptions,
  type PlanActivationOptions,
  type PreparePromotionOptions,
  type RecordProofOptions,
  type VerifyPresentedRegistryCandidatesInput,
} from "@project-shape/core";

export function executeVerifyRegistryCandidatesTool(
  input: VerifyPresentedRegistryCandidatesInput,
): string {
  return canonicalizeJson(verifyPresentedRegistryCandidates(input));
}

export function executeApproveSelectionTool(
  input: ApproveBuilderSelectionInput,
): string {
  return canonicalizeJson(approveBuilderSelection(input));
}

export function executeApprovePlanTool(input: ApproveBuilderPlanInput): string {
  return canonicalizeJson(approveBuilderPlan(input));
}

export type McpApplyInput = Omit<
  ApplyActivationOptions,
  "executionMode" | "force"
> & {
  discovery: BuilderDiscoveryReceipt;
  selectionApproval: BuilderSelectionApproval;
  planApproval: BuilderPlanApproval;
};

export function executeInspectTool(input: InspectCustomerOptions): string {
  return canonicalizeJson(inspectCustomer(input));
}

export async function executePlanTool(
  input: PlanActivationOptions,
): Promise<string> {
  return canonicalizeJson(await planActivation(input));
}

export async function executeApplyTool(input: McpApplyInput): Promise<string> {
  const { discovery, selectionApproval, planApproval, ...activation } = input;
  assertApprovedBuilderSelection(discovery, selectionApproval);
  assertApprovedBuilderPlan(selectionApproval, activation.plan, planApproval);
  return canonicalizeJson(
    await applyActivation({
      ...activation,
      executionMode: "AUTOMATION",
    }),
  );
}

export async function executeProofTool(
  input: RecordProofOptions,
): Promise<string> {
  return canonicalizeJson(await recordProof(input));
}

export async function executePromoteTool(
  input: PreparePromotionOptions,
): Promise<string> {
  return canonicalizeJson(await preparePromotion(input));
}

export async function executeCheckUpstreamTool(
  input: CheckUpstreamOptions,
): Promise<string> {
  return canonicalizeJson(await checkUpstream(input));
}
