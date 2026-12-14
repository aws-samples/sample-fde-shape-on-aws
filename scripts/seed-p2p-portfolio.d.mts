import type { AgentRegistryControlClient } from "@aws-sdk/client-agent-registry-control";
import type { S3Client } from "@aws-sdk/client-s3";
import type { PreparedPortfolioAsset } from "../packages/core/dist/index.js";

export function assertPrivateVersionedArtifactStorage(options: {
  versioningStatus?: string | undefined;
  publicAccessBlock?: Record<string, unknown> | undefined;
}): void;

export function seedAsset(options: {
  prepared: PreparedPortfolioAsset;
  registryId: string;
  bucket: string;
  publisherClient: AgentRegistryControlClient;
  curatorClient?: AgentRegistryControlClient | undefined;
  s3: S3Client;
  approve: boolean;
  artifactPrefix: string;
}): Promise<{ assetRef: string; status: string }>;
