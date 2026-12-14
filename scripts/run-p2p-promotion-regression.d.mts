export interface PromotionRegressionSummary {
  schemaVersion: "shape.p2p-promotion-executability.v1";
  assetRef: "evaluation-pack.invoice-exception-v1@1.1.1";
  candidateId: string;
  candidateDigest: string;
  artifactDigest: string;
  caseId: "SYN-RECEIPT-007";
  caseDigest: string;
  inputDigest: string;
  execution: "DETERMINISTIC_ORACLE_SELF_TEST";
  observedModelOutput: false;
  modelQualityClaimed: false;
  checks: Array<{
    evaluator: string;
    entrypoint: string;
    exitCode: 0;
    outputDigest: string;
    contractSatisfied: true;
  }>;
  outcome: "PASS";
  customerFilesCopied: false;
  customerIdentifiersIncluded: false;
  rawCustomerEvidenceIncluded: false;
}

export function runP2PPromotionRegression(options: {
  workspace: string;
  portfolio?: string;
  python?: string;
  runEvaluator?: (options: {
    python: string;
    entrypoint: string;
    inputPath: string;
  }) => {
    exitCode: number;
    output: {
      schemaVersion: string;
      evaluator: string;
      value: number;
      label: string;
      passed: boolean;
    };
  };
}): Promise<PromotionRegressionSummary>;
