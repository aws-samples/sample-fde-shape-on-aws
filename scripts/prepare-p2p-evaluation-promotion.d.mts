export interface PrepareP2PEvaluationPromotionOptions {
  workspace: string;
  proofAttestation?: string;
  preparedAt: string;
  preparedByAlias: string;
}

export function prepareP2PEvaluationPromotion(
  options: PrepareP2PEvaluationPromotionOptions,
): Promise<{
  candidate: {
    candidateId: string;
    assetRef: string;
    proposedVersion: string;
  };
  summary: {
    proposedAssetRef: string;
    syntheticRegressionCaseId: string;
    generatedCaseCount: number;
    customerFilesCopied: false;
  };
  generatedPortfolioPath: string;
  rediscoveryPortfolioPath: string;
  rediscoverySelectionPath: string;
}>;
