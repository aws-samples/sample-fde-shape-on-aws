export const DEFAULT_DISCOVERY_QUERY: string;

export function createScopedAwsClients(
  region: string,
  registryCredentials: object | undefined,
  artifactCredentials: object,
): unknown;

export function resolveEngagementAccessInput(options: {
  registryId?: string;
  artifactBucket?: string;
  artifactReaderRoleArn?: string;
}):
  | {
      mode: "CUSTOMER_DIRECT";
      registryId: string;
      artifactBucket: string;
      artifactReaderRoleArn: string;
    }
  | { mode: "PARTNER_STACK" };

export function assumeConsumerRole(
  region: string,
  roleArn: string,
): Promise<object>;

export function assumeArtifactReaderRole(
  region: string,
  roleArn: string,
  externalId: string,
  sourceCredentials?: object,
): Promise<object>;

export function prepareP2PEngagement(options: {
  region: string;
  catalogProfile?: string;
  stackName?: string;
  registryId?: string;
  artifactBucket?: string;
  artifactReaderRoleArn?: string;
  portfolio: string;
  selection: string;
  discoveryReceipt?: string;
  selectionApproval?: string;
  planOnly?: boolean;
  nativeToolCatalog?: boolean;
  workspace: string;
  customerRepository?: string;
  discoveryQuery: string;
  artifactReaderExternalId: string;
  activatedAt: string;
  discoveredAt: string;
  fetchedAt: string;
  podAlias: string;
  engagementRef: string;
}): Promise<{
  workspace: string;
  customerRepository: string;
  plan: { planId: string };
  applyResult?: { written: unknown[]; staged: unknown[] };
  selectedAssetCount: number;
  mcpMatchedAssetCount: number;
  additionalLiveMetadataQueries: { assetRef: string; query: string }[];
  lifecycleEventCount: number;
}>;

export function catalogNamesFoundInMcpResponse(
  response: unknown,
  preparedAssets: ReadonlyArray<{
    assetRef: string;
    template: {
      kind: string;
      name: string;
      version: string;
    };
  }>,
): string[];

export function catalogRecordsFoundInMcpResponse(response: unknown): Array<{
  name: string;
  recordVersion?: string;
}>;

export interface RegistryMcpRecord {
  recordId: string;
  name: string;
  recordType: "AGENT" | "CUSTOM" | "MCP" | "SKILL";
  recordVersion: string;
  status: "APPROVED";
  description?: string;
  descriptors: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ExactArtifactReference {
  bucket: string;
  key: string;
  versionId: string;
  digest: string;
}

export function registryRecordsFoundInMcpResponse(
  response: unknown,
): RegistryMcpRecord[];

export function exactArtifactReferenceFromMcpRecord(
  record: RegistryMcpRecord,
): ExactArtifactReference;

export function assertMcpArtifactBoundary(
  ref: string,
  artifact: ExactArtifactReference,
  expected: {
    expectedBucket: string;
    preparedDigest: string;
    approvedDigest: string;
  },
): void;

export function applySelectionOverrides<
  T extends {
    components: Array<{ assetRef: string }>;
    placements: Array<{ assetRef: string }>;
  },
>(
  recipe: T,
  selection: {
    assetRefOverrides?: Record<string, string>;
  },
  selectedRefs: string[],
): T;

export function withNativeToolCatalogPlacement<
  T extends {
    recipeId: string;
    description: string;
    placements: Array<{
      assetRef: string;
      sourcePath: string;
      targetPath: string;
      strategy: string;
      onConflict: string;
    }>;
  },
>(recipe: T, selectedRefs: string[]): T;
