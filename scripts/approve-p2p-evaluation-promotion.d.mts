export interface ApproveP2PEvaluationPromotionOptions {
  workspace: string;
  portfolio?: string;
  submissionSummary?: string;
  region: string;
  stackName: string;
  statusReason: string;
  dryRun: boolean;
  python?: string;
}

export interface ValidatedP2PEvaluationApproval {
  status: "VALIDATED";
  assetRef: "evaluation-pack.invoice-exception-v1@1.1.1";
  executabilityGate: "PASS";
  candidateDigestVerified: true;
  preparedArtifactDigestVerified: true;
  registryStatus: "NOT_READ";
  artifactStatus: "NOT_READ";
}

export interface ApprovedP2PEvaluationPromotion {
  schemaVersion: "shape.p2p-publication-approval-summary.v1";
  status: "APPROVED";
  assetRef: "evaluation-pack.invoice-exception-v1@1.1.1";
  candidateDigest: string;
  preparedArtifactDigest: string;
  executabilityGatePassed: true;
  promotionRegressionCandidateDigest: string;
  promotionRegressionArtifactDigest: string;
  registryId: string;
  recordId: string;
  descriptorVerified: true;
  exactVersionedArtifactVerified: true;
  customerDataIncluded: false;
  customerIdentifiersIncluded: false;
  rawCustomerEvidenceIncluded: false;
}

export function approveP2PEvaluationPromotion(
  options: ApproveP2PEvaluationPromotionOptions,
): Promise<ValidatedP2PEvaluationApproval | ApprovedP2PEvaluationPromotion>;
