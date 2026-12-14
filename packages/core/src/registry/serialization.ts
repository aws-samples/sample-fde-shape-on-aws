import type {
  A2aAgentCardDescriptor,
  AgentSkillsDefinitionDescriptor,
  Descriptors,
  McpServerDescriptor,
} from "@aws-sdk/client-agent-registry-control";

import { validateAssetSemantics } from "../asset/index.js";
import { canonicalizeJson } from "../canonical/index.js";
import { ShapeError } from "../errors.js";
import type { ShapeAsset } from "../types/index.js";
import {
  resolveExactS3Artifact,
  type ExactS3ArtifactReference,
} from "./artifacts.js";

export interface AgentDescriptorInput {
  recordType: "AGENT";
  descriptor: A2aAgentCardDescriptor;
}

export interface McpDescriptorInput {
  recordType: "MCP";
  descriptor: McpServerDescriptor;
}

export interface SkillDescriptorInput {
  recordType: "SKILL";
  descriptor: AgentSkillsDefinitionDescriptor;
}

export type NativeDescriptorInput =
  AgentDescriptorInput | McpDescriptorInput | SkillDescriptorInput;

export interface SerializedRegistryRecord {
  assetId: string;
  artifact: ExactS3ArtifactReference;
  name: string;
  displayName: string;
  description: string;
  recordType: ShapeAsset["recordType"];
  recordVersion: string;
  descriptors: Descriptors;
  tags: Record<string, string>;
}

const DELIVERY_METADATA_MARKER = "\n\nSHAPE_DELIVERY_METADATA_V1=";

export interface RegistryDeliveryMetadata {
  description: string;
  prerequisites: string[];
  knownLimitations: string[];
  artifact: ExactS3ArtifactReference;
}

export function formatRegistryDescription(
  asset: Pick<ShapeAsset, "description" | "applicability" | "proof" | "source">,
): string {
  const artifact = resolveExactS3Artifact(asset.source);
  const description = `${asset.description}${DELIVERY_METADATA_MARKER}${canonicalizeJson(
    {
      prerequisites: [...asset.applicability.prerequisites].sort(),
      knownLimitations: [...asset.proof.knownLimitations].sort(),
      artifact,
    },
  )}`;
  if (description.length > 4_096) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "Registry delivery metadata exceeds the Registry description limit.",
    );
  }
  return description;
}

export function parseRegistryDescription(
  value: string,
): RegistryDeliveryMetadata | undefined {
  const marker = value.lastIndexOf(DELIVERY_METADATA_MARKER);
  if (marker < 0) return undefined;
  const description = value.slice(0, marker);
  const metadata = JSON.parse(
    value.slice(marker + DELIVERY_METADATA_MARKER.length),
  ) as {
    prerequisites?: unknown;
    knownLimitations?: unknown;
    artifact?: unknown;
  };
  if (
    !Array.isArray(metadata.prerequisites) ||
    !metadata.prerequisites.every((entry) => typeof entry === "string") ||
    !Array.isArray(metadata.knownLimitations) ||
    metadata.knownLimitations.length === 0 ||
    !metadata.knownLimitations.every((entry) => typeof entry === "string") ||
    metadata.artifact === null ||
    typeof metadata.artifact !== "object"
  ) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "Registry delivery metadata is invalid.",
    );
  }
  return {
    description,
    prerequisites: [...metadata.prerequisites].sort(),
    knownLimitations: [...metadata.knownLimitations].sort(),
    artifact: resolveExactS3Artifact({
      uri: `s3://${String(
        (metadata.artifact as ExactS3ArtifactReference).bucket,
      )}/${String((metadata.artifact as ExactS3ArtifactReference).key)
        .split("/")
        .map(encodeURIComponent)
        .join("/")}?versionId=${encodeURIComponent(
        String((metadata.artifact as ExactS3ArtifactReference).versionId),
      )}`,
      immutableRef: `versionId:${String(
        (metadata.artifact as ExactS3ArtifactReference).versionId,
      )}`,
      digest: String((metadata.artifact as ExactS3ArtifactReference).digest),
    }),
  };
}

export function stableAssetId(
  asset: Pick<ShapeAsset, "kind" | "name">,
): string {
  return `shape.${asset.kind.toLowerCase().replaceAll("_", "-")}.${asset.name}`;
}

function nativeDescriptors(input: NativeDescriptorInput): Descriptors {
  switch (input.recordType) {
    case "AGENT":
      return { a2aAgentCard: input.descriptor };
    case "MCP":
      return { mcpServer: input.descriptor };
    case "SKILL":
      return { agentSkillsDefinition: input.descriptor };
  }
}

export function serializeRegistryRecord(
  asset: ShapeAsset,
  nativeDescriptor?: NativeDescriptorInput,
): SerializedRegistryRecord {
  validateAssetSemantics(asset);
  const artifact = resolveExactS3Artifact(asset.source);
  const assetId = stableAssetId(asset);

  let descriptors: Descriptors;
  if (asset.recordType === "CUSTOM") {
    if (nativeDescriptor !== undefined) {
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "CUSTOM records cannot carry a native descriptor.",
      );
    }
    descriptors = { custom: { data: canonicalizeJson(asset) } };
  } else {
    if (
      nativeDescriptor === undefined ||
      nativeDescriptor.recordType !== asset.recordType
    ) {
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "Native record type and descriptor type must match.",
      );
    }
    descriptors = nativeDescriptors(nativeDescriptor);
  }

  return {
    assetId,
    artifact,
    name: assetId,
    displayName: asset.displayName,
    description: formatRegistryDescription(asset),
    recordType: asset.recordType,
    recordVersion: asset.version,
    descriptors,
    tags: {
      "shape:asset-id": assetId,
      "shape:asset-kind": asset.kind,
      "shape:owner-primary": asset.owner.primary,
      "shape:owner-secondary": asset.owner.secondary,
      "shape:tier": asset.tier,
      "shape:artifact-bucket": artifact.bucket,
      "shape:artifact-key": artifact.key,
      "shape:artifact-version-id": artifact.versionId,
      "shape:artifact-sha256": artifact.digest,
    },
  };
}
