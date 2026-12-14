export interface BuilderSessionEvidence {
  schemaVersion: "shape.builder-session.v1";
  sessionEvidenceId: string;
  surface: string;
  freshSession: true;
  requestDigest: string;
  discoveryId: string;
  discoveryDigest: string;
  registryMcpTool: "search_discoverable_registry_records";
  shapeVerificationTool: "shape_verify_registry_candidates";
  humanSelectionDeferred: true;
  operatorAttested: true;
  independentTranscriptVerification: false;
  rawPromptStored: false;
  rawTranscriptStored: false;
  rawRegistryResponseStored: false;
  customerIdentifiersIncluded: false;
  liveResourceCoordinatesIncluded: false;
  recordedAt: string;
}

export function recordBuilderSession(options: {
  request: string;
  discovery: string;
  output: string;
  recordedAt: string;
  surface?: string;
}): Promise<BuilderSessionEvidence>;
