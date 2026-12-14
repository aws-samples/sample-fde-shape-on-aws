export const DEFAULT_SECOND_POD_ALIAS: "pod-beta";
export const DEFAULT_SECOND_ENGAGEMENT_REF: "eng-demo0002";

export interface P2PSecondPodEngagementOptions {
  region: string;
  stackName: string;
  registryId?: string;
  artifactBucket?: string;
  artifactReaderRoleArn?: string;
  portfolio: string;
  selection: string;
  workspace: string;
  discoveryQuery: string;
  artifactReaderExternalId?: string;
  activatedAt: string;
  discoveredAt: string;
  fetchedAt: string;
  podAlias: string;
  engagementRef: string;
}

export interface P2PSecondPodEngagementResult {
  selectedAssetCount: number;
  mcpMatchedAssetCount: number;
  lifecycleEventCount: number;
  applyResult: {
    written: unknown[];
    staged: unknown[];
  };
}

export interface RunP2PSecondPodOptions {
  promotionWorkspace: string;
  workspace?: string;
  activatedAt: string;
  discoveredAt: string;
  fetchedAt: string;
  region?: string;
  stackName?: string;
  registryId?: string;
  artifactBucket?: string;
  artifactReaderRoleArn?: string;
  discoveryQuery?: string;
  artifactReaderExternalId?: string;
  podAlias?: string;
  engagementRef?: string;
  prepareEngagement?: (
    options: P2PSecondPodEngagementOptions,
  ) => Promise<P2PSecondPodEngagementResult>;
}

export interface P2PSecondPodSummary {
  schemaVersion: "shape.p2p-second-pod-summary.v1";
  status: "PREPARED";
  proposedAssetRef: string;
  podAlias: string;
  engagementRef: string;
  discoveredAt: string;
  fetchedAt: string;
  activatedAt: string;
  selectedAssetCount: number;
  mcpMatchedAssetCount: number;
  writtenFileCount: number;
  stagedFileCount: number;
  overwrittenFileCount: 0;
  lifecycleEventCount: number;
  exactVersionAndDigestVerified: true;
  activationApplied: true;
  registryDiscoverySource: "SHAPE_MCP";
  customerIdentifiersIncluded: false;
  rawCustomerEvidenceIncluded: false;
}

export function runP2PSecondPod(
  options: RunP2PSecondPodOptions,
): Promise<P2PSecondPodSummary>;

export function formatP2PSecondPodSummary(summary: P2PSecondPodSummary): string;
