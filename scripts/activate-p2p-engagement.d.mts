export function activateP2PEngagement(options: {
  workspace: string;
  planApproval: string;
  discoveryReceipt?: string;
  activatedAt: string;
  podAlias: string;
  engagementRef: string;
  activationSource?: "SHAPE_CLI" | "SHAPE_MCP";
}): Promise<{
  schemaVersion: "shape.p2p-builder-activation-summary.v1";
  status: "ACTIVATED";
  planId: string;
  selectionId: string;
  approvalId: string;
  selectionApprovalMechanism:
    | "CODING_AGENT_CONFIRMATION"
    | "MCP_FORM_ELICITATION"
    | "TERMINAL_CONFIRMATION";
  planApprovalMechanism:
    | "CODING_AGENT_CONFIRMATION"
    | "MCP_FORM_ELICITATION"
    | "TERMINAL_CONFIRMATION";
  requestDigest: string;
  artifactVerificationDigest: string;
  applyResultDigest: string;
  writtenFileCount: number;
  stagedFileCount: number;
  overwrittenFileCount: 0;
  lifecycleEventCount: number;
  activationSource: "SHAPE_CLI" | "SHAPE_MCP";
  rawPromptStored: false;
  customerIdentifiersIncluded: false;
}>;
