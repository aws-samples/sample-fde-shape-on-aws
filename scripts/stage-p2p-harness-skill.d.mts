import type { S3Client } from "@aws-sdk/client-s3";

export interface StageP2PHarnessSkillOptions {
  customerRepository: string;
  bucket: string;
  region: string;
  evidencePath?: string;
  assetRef?: string;
  planId?: string;
  projectRoot?: string;
  harnessName?: string;
  s3Client?: S3Client;
}

export interface StageP2PHarnessSkillResult {
  schemaVersion: "shape.m6-harness-skill-stage.v1";
  assetRef: string;
  activationDigest: string;
  contentDigest: string;
  objectCount: number;
  allObjectsVersioned: boolean;
  skillUri: string;
  customerOwnedStore: true;
  deploymentExecuted: false;
  rawCustomerEvidencePublished: false;
}

export function stageP2PHarnessSkill(
  options: StageP2PHarnessSkillOptions,
): Promise<StageP2PHarnessSkillResult>;
