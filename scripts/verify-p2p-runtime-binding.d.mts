export interface VerifyP2PRuntimeBindingOptions {
  customerRepository: string;
  projectRoot: string;
  profile?: string;
  region?: string;
  materializationSummary: string;
  skillStageSummary: string;
  policyBindingSummary: string;
  runtimeOverlay: string;
  output: string;
  selectedAssetRefs?: string[];
  planId?: string;
  projectName?: string;
  harnessName?: string;
  gatewayName?: string;
  evaluatorName?: string;
  policyName?: string;
  targetName?: string;
}

export interface P2PRuntimeBindingSummary {
  schemaVersion: "shape.p2p-runtime-binding-summary.v1";
  status: "PASS";
  activationManifestDigest: string;
  exactActivatedAssetsBound: true;
  boundAssets: Array<{
    assetRef: string;
    fileCount: number;
    activatedDigest: string;
    deployedFileSetDigest: string;
    byteIdentical: true;
  }>;
  runtimeAdapter: {
    source: "REFERENCE_P2P_RUNTIME_OVERLAY";
    fileCount: number;
    deployedFileSetDigest: string;
    sourceEquivalent: true;
    verificationModes: Array<"BYTE_IDENTICAL" | "PYTHON_AST_EQUIVALENT">;
  };
  managedHarnessConfigured: true;
  gatewayConfigured: true;
  customEvaluatorConfigured: true;
  policyEnforcementConfigured: true;
  customerOwnedSkillStore: true;
  rawCustomerEvidenceIncluded: false;
  customerIdentifiersIncluded: false;
}

export function verifyP2PRuntimeBinding(
  options: VerifyP2PRuntimeBindingOptions,
): Promise<P2PRuntimeBindingSummary>;
