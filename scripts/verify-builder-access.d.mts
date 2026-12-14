export interface BuilderAccessEvidence {
  schemaVersion: "shape.builder-access-proof.v2";
  checkedAt: string;
  registryAuthorization: "AWS_RAM_CONSUMER";
  incomingRegistryShareVisible: true;
  ramResourceAssociation: "ASSOCIATED";
  ramPrincipalAssociation: "ASSOCIATED";
  ramManagedPermission: "AWSRAMPermissionAgentRegistryForConsumer";
  registryMcpExactApprovedRecordCount: number;
  candidateRefs: string[];
  directArtifactAccess: "DENIED";
  artifactAuthorization: "EXTERNAL_ID_ASSUMED_ROLE";
  artifactReaderRoleAssumption: "VERIFIED";
  artifactBytesReadDuringAccessProof: false;
  exactArtifactVerificationDeferredUntilSelectionApproval: true;
  partnerAccessToCustomerGranted: false;
  rawRegistryResponseStored: false;
  artifactBytesStored: false;
  customerIdentifiersIncluded: false;
  liveResourceCoordinatesIncluded: false;
}

export function createBuilderAccessEvidence(input: {
  checkedAt: string;
  ramResourceAssociated: boolean;
  ramPrincipalAssociated: boolean;
  ramConsumerPermissionAttached: boolean;
  candidateRefs: string[];
  directArtifactAccessDenied: boolean;
  artifactReaderRoleAssumed: boolean;
}): BuilderAccessEvidence;

export function verifyBuilderAccess(
  options: Record<string, unknown>,
  dependencies?: Record<string, unknown>,
): Promise<BuilderAccessEvidence>;

export function formatBuilderAccessEvidence(
  evidence: BuilderAccessEvidence,
): string;
