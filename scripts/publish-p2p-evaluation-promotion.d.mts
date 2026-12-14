export interface PublishP2PEvaluationPromotionOptions {
  workspace: string;
  portfolio?: string;
  region: string;
  stackName: string;
  publishedAt: string;
  podAlias: string;
  engagementRef: string;
  dryRun: boolean;
  python?: string;
}

export interface VerifyP2PEvaluationPromotionOptions extends PublishP2PEvaluationPromotionOptions {
  submissionSummary?: string;
  approvalSummary?: string;
}

export interface ValidatedP2PEvaluationPromotion {
  status: "VALIDATED";
  assetRef: "evaluation-pack.invoice-exception-v1@1.1.1";
  executabilityGate: "PASS";
  artifactStatus: "NOT_UPLOADED" | "NOT_READ";
  registryStatus: "NOT_UPDATED" | "NOT_READ";
}

export interface SubmittedP2PEvaluationPromotion {
  status: "SUBMITTED";
  schemaVersion: "shape.p2p-publication-submission-summary.v1";
  assetRef: "evaluation-pack.invoice-exception-v1@1.1.1";
  artifactStatus: "UPLOADED" | "ALREADY_UPLOADED";
  registryStatus: "PENDING_APPROVAL" | "APPROVED";
  executabilityGate: {
    path: "evidence/promotion-regression.json";
    outcome: "PASS";
    candidateDigest: string;
    artifactDigest: string;
    execution: "DETERMINISTIC_ORACLE_SELF_TEST";
    observedModelOutput: false;
    modelQualityClaimed: false;
  };
  priorRevisionRemainedDiscoverableDuringReview: true;
  customerDataIncluded: false;
  customerIdentifiersIncluded: false;
  rawCustomerEvidenceIncluded: false;
}

export interface PublishedP2PEvaluationPromotion {
  status: "PUBLISHED";
  schemaVersion: "shape.p2p-publication-summary.v1";
  assetRef: "evaluation-pack.invoice-exception-v1@1.1.1";
  artifactStatus: "ALREADY_UPLOADED";
  registryStatus: "APPROVED";
  approved: true;
  discoverable: true;
  exactDigestVerified: true;
  executabilityGatePassed: true;
  priorRevisionRemainedDiscoverableDuringReview: boolean;
  customerDataIncluded: false;
  customerIdentifiersIncluded: false;
  rawCustomerEvidenceIncluded: false;
}

export type PublishP2PEvaluationPromotionResult =
  ValidatedP2PEvaluationPromotion | SubmittedP2PEvaluationPromotion;

export type VerifyP2PEvaluationPromotionResult =
  ValidatedP2PEvaluationPromotion | PublishedP2PEvaluationPromotion;

export function publishP2PEvaluationPromotion(
  options: PublishP2PEvaluationPromotionOptions,
): Promise<PublishP2PEvaluationPromotionResult>;

export function verifyP2PEvaluationPromotion(
  options: VerifyP2PEvaluationPromotionOptions,
): Promise<VerifyP2PEvaluationPromotionResult>;
