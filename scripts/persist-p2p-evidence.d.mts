import type {
  EvidenceExportApproval,
  EvidenceExportPreview,
} from "../packages/core/dist/index.js";

export interface PersistP2PEvidenceOptions {
  region: string;
  stackName: string;
  eventDirectory: string;
  attestationPath?: string;
  dryRun: boolean;
  partnerAccountId: string;
  approvalPath?: string;
  approval?: EvidenceExportApproval;
}

export interface PersistP2PEvidenceResult {
  status: "PERSISTED" | "VALIDATED";
  eventCount: number;
  attestationCount: number;
  recorded: number;
  alreadyRecorded: number;
  exportPreview?: EvidenceExportPreview;
  exportPreviewRef?: string;
}

export function persistP2PEvidence(
  options: PersistP2PEvidenceOptions,
): Promise<PersistP2PEvidenceResult>;
