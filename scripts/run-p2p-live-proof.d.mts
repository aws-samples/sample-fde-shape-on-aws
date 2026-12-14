export interface LiveProofCommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

export interface P2PLiveProofResult {
  status: "LIVE_PROOF_PASSED";
  managedHarnessInvoked: true;
  customEvaluationPassed: true;
  finalResponseContractPassed: true;
  businessResultPassed: true;
  invalidApprovalWriteDenied: true;
  invocationAttempts: number;
  evaluationAttempts: number;
  sessionRef: string;
  rawCustomerEvidenceIncluded: false;
}

export function parseP2PFinalResponse(
  transcript: Array<{ kind: string; text?: string }>,
): Record<string, unknown>;

export function runP2PLiveProof(options: {
  projectRoot: string;
  evidenceDirectory: string;
  profile?: string;
  region: string;
  sessionId?: string;
  promptFile?: string;
  expectedResultFile: string;
  harnessName?: string;
  gatewayName?: string;
  evaluatorName?: string;
  projectName?: string;
  policyName?: string;
  targetName?: string;
  writeTool?: string;
  maxEvaluationAttempts?: number | string;
  evaluationDelayMs?: number | string;
  maxInvocationAttempts?: number | string;
  invocationRetryDelayMs?: number | string;
  runCommand?: (
    command: string,
    args: string[],
    options: { cwd: string; env: NodeJS.ProcessEnv },
  ) => LiveProofCommandResult;
  sleep?: (milliseconds: number) => Promise<void>;
  onEvidence?: (evidence: Record<string, unknown>) => Promise<void>;
}): Promise<P2PLiveProofResult>;
