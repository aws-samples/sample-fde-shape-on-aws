#!/usr/bin/env node
import process from "node:process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  GetResourceShareAssociationsCommand,
  ListResourceSharePermissionsCommand,
  RAMClient,
} from "@aws-sdk/client-ram";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { defaultProvider } from "@aws-sdk/credential-provider-node";

import { canonicalizeJson } from "../packages/core/dist/index.js";
import {
  assumeArtifactReaderRole,
  DEFAULT_DISCOVERY_QUERY,
  exactArtifactReferenceFromMcpRecord,
  registryRecordsFoundInMcpResponse,
  searchRegistryMcp,
} from "./prepare-p2p-engagement.mjs";

function option(name, fallback) {
  const prefix = `--${name}=`;
  return (
    process.argv
      .slice(2)
      .find((entry) => entry.startsWith(prefix))
      ?.slice(prefix.length) ?? fallback
  );
}

function required(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing required value ${label}.`);
  }
  return value;
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${canonicalizeJson(value)}\n`, { flag: "wx" });
}

function isAccessDenied(error) {
  return (
    error?.name === "AccessDenied" ||
    error?.name === "AccessDeniedException" ||
    error?.$metadata?.httpStatusCode === 403
  );
}

export function createBuilderAccessEvidence({
  checkedAt,
  ramResourceAssociated,
  ramPrincipalAssociated,
  ramConsumerPermissionAttached,
  candidateRefs,
  directArtifactAccessDenied,
  artifactReaderRoleAssumed,
}) {
  if (
    !ramResourceAssociated ||
    !ramPrincipalAssociated ||
    !ramConsumerPermissionAttached ||
    candidateRefs.length === 0 ||
    !directArtifactAccessDenied ||
    !artifactReaderRoleAssumed
  ) {
    throw new Error(
      "The builder access path did not satisfy every authorization boundary.",
    );
  }
  return {
    schemaVersion: "shape.builder-access-proof.v2",
    checkedAt,
    registryAuthorization: "AWS_RAM_CONSUMER",
    incomingRegistryShareVisible: true,
    ramResourceAssociation: "ASSOCIATED",
    ramPrincipalAssociation: "ASSOCIATED",
    ramManagedPermission: "AWSRAMPermissionAgentRegistryForConsumer",
    registryMcpExactApprovedRecordCount: candidateRefs.length,
    candidateRefs: [...candidateRefs].sort(),
    directArtifactAccess: "DENIED",
    artifactAuthorization: "EXTERNAL_ID_ASSUMED_ROLE",
    artifactReaderRoleAssumption: "VERIFIED",
    artifactBytesReadDuringAccessProof: false,
    exactArtifactVerificationDeferredUntilSelectionApproval: true,
    partnerAccessToCustomerGranted: false,
    rawRegistryResponseStored: false,
    artifactBytesStored: false,
    customerIdentifiersIncluded: false,
    liveResourceCoordinatesIncluded: false,
  };
}

export async function verifyBuilderAccess(
  {
    region,
    registryId,
    registryArn,
    artifactBucket,
    artifactReaderRoleArn,
    artifactReaderExternalId,
    partnerProfile,
    customerProfile,
    customerPrincipal,
    checkedAt,
    discoveryQuery = DEFAULT_DISCOVERY_QUERY,
  },
  dependencies = {},
) {
  const customerCredentials =
    dependencies.customerCredentials ??
    defaultProvider({ profile: customerProfile });
  const partnerCredentials =
    dependencies.partnerCredentials ??
    defaultProvider({ profile: partnerProfile });
  const ram =
    dependencies.ramClient ??
    new RAMClient({ region, credentials: partnerCredentials });
  const directS3 =
    dependencies.directS3Client ??
    new S3Client({ region, credentials: customerCredentials });
  const search = dependencies.searchRegistryMcp ?? searchRegistryMcp;
  const assumeReader =
    dependencies.assumeArtifactReaderRole ?? assumeArtifactReaderRole;

  const resourceAssociations = await ram.send(
    new GetResourceShareAssociationsCommand({
      associationType: "RESOURCE",
      resourceArn: registryArn,
      associationStatus: "ASSOCIATED",
    }),
  );
  const principalAssociations = await ram.send(
    new GetResourceShareAssociationsCommand({
      associationType: "PRINCIPAL",
      principal: customerPrincipal,
      associationStatus: "ASSOCIATED",
    }),
  );
  const resourceShares = new Set(
    (resourceAssociations.resourceShareAssociations ?? [])
      .filter(
        (association) =>
          association.associatedEntity === registryArn &&
          association.status === "ASSOCIATED",
      )
      .map((association) => association.resourceShareArn)
      .filter((value) => typeof value === "string"),
  );
  const sharedArn = (
    principalAssociations.resourceShareAssociations ?? []
  ).find(
    (association) =>
      association.associatedEntity === customerPrincipal &&
      association.status === "ASSOCIATED" &&
      resourceShares.has(association.resourceShareArn),
  )?.resourceShareArn;
  const ramResourceAssociated = resourceShares.size > 0;
  const ramPrincipalAssociated = sharedArn !== undefined;
  if (!ramResourceAssociated || !ramPrincipalAssociated) {
    throw new Error(
      "The partner Registry RAM resource and customer principal are not associated in the same share.",
    );
  }
  const permissions = await ram.send(
    new ListResourceSharePermissionsCommand({
      resourceShareArn: sharedArn,
    }),
  );
  const ramConsumerPermissionAttached = (permissions.permissions ?? []).some(
    (permission) =>
      permission.arn?.endsWith("/AWSRAMPermissionAgentRegistryForConsumer") ===
        true && permission.status === "ASSOCIATED",
  );
  if (!ramConsumerPermissionAttached) {
    throw new Error(
      "The Registry share does not use the Agent Registry Consumer permission required for MCP invocation.",
    );
  }

  const mcpResponse = await search({
    region,
    registryId,
    credentials: customerCredentials,
    query: discoveryQuery,
  });
  const records = registryRecordsFoundInMcpResponse(mcpResponse);
  if (records.length === 0) {
    throw new Error(
      "Registry MCP returned no exact approved locator-bearing records.",
    );
  }
  const sortedRecords = [...records].sort(
    (left, right) =>
      left.name.localeCompare(right.name) ||
      left.recordVersion.localeCompare(right.recordVersion),
  );
  const firstRecord = sortedRecords[0];
  if (firstRecord === undefined) {
    throw new Error("Registry MCP returned no approved record.");
  }
  const artifact = exactArtifactReferenceFromMcpRecord(firstRecord);
  if (artifact.bucket !== artifactBucket) {
    throw new Error(
      "The Registry artifact locator crossed the approved bucket boundary.",
    );
  }

  let directArtifactAccessDenied = false;
  try {
    await directS3.send(
      new GetObjectCommand({
        Bucket: artifact.bucket,
        Key: artifact.key,
        VersionId: artifact.versionId,
      }),
    );
  } catch (error) {
    if (!isAccessDenied(error)) throw error;
    directArtifactAccessDenied = true;
  }
  if (!directArtifactAccessDenied) {
    throw new Error(
      "The customer workspace identity unexpectedly read partner artifact bytes directly.",
    );
  }

  const artifactCredentials = await assumeReader(
    region,
    artifactReaderRoleArn,
    artifactReaderExternalId,
    customerCredentials,
  );
  const assumedIdentity =
    dependencies.assumedIdentityClient ??
    new STSClient({ region, credentials: artifactCredentials });
  await assumedIdentity.send(new GetCallerIdentityCommand({}));

  return createBuilderAccessEvidence({
    checkedAt,
    ramResourceAssociated,
    ramPrincipalAssociated,
    ramConsumerPermissionAttached,
    candidateRefs: sortedRecords.map(
      (record) => `${record.name}@${record.recordVersion}`,
    ),
    directArtifactAccessDenied,
    artifactReaderRoleAssumed: true,
  });
}

export function formatBuilderAccessEvidence(evidence) {
  return [
    "BUILDER ACCESS PROOF",
    `registryShare=${evidence.incomingRegistryShareVisible ? "VISIBLE" : "MISSING"}`,
    `registryMcpExactApprovedRecords=${evidence.registryMcpExactApprovedRecordCount}`,
    `directArtifactAccess=${evidence.directArtifactAccess}`,
    `artifactReaderRoleAssumption=${evidence.artifactReaderRoleAssumption}`,
    `artifactBytesReadDuringAccessProof=${evidence.artifactBytesReadDuringAccessProof}`,
    "RESULT READY",
    "",
  ].join("\n");
}

async function main() {
  const evidence = await verifyBuilderAccess({
    region: option("region", process.env.AWS_REGION ?? "us-west-2"),
    registryId: required(
      option("registry-id", process.env.PARTNER_REGISTRY_ID),
      "Registry identifier",
    ),
    registryArn: required(
      option("registry-arn", process.env.PARTNER_REGISTRY_ARN),
      "Registry ARN",
    ),
    artifactBucket: required(
      option("artifact-bucket", process.env.PARTNER_ARTIFACT_BUCKET),
      "artifact bucket",
    ),
    artifactReaderRoleArn: required(
      option(
        "artifact-reader-role-arn",
        process.env.PARTNER_ARTIFACT_READER_ROLE_ARN,
      ),
      "artifact reader role ARN",
    ),
    artifactReaderExternalId: required(
      option(
        "artifact-reader-external-id",
        process.env.SHAPE_ARTIFACT_READER_EXTERNAL_ID,
      ),
      "artifact reader external ID",
    ),
    partnerProfile: required(
      option("partner-profile", process.env.PARTNER_AWS_PROFILE),
      "partner AWS profile",
    ),
    customerProfile: required(
      option("customer-profile", process.env.CUSTOMER_AWS_PROFILE),
      "customer workspace AWS profile",
    ),
    customerPrincipal: required(
      option("customer-principal", process.env.CUSTOMER_ACCOUNT_ID),
      "customer RAM principal",
    ),
    checkedAt: option("checked-at", new Date().toISOString()),
    discoveryQuery: option("discovery-query", DEFAULT_DISCOVERY_QUERY),
  });
  const output = required(
    option("output"),
    "sanitized builder access evidence output",
  );
  await writeJson(resolve(output), evidence);
  process.stdout.write(formatBuilderAccessEvidence(evidence));
}

const entryPoint = process.argv[1];
if (
  entryPoint !== undefined &&
  import.meta.url === pathToFileURL(resolve(entryPoint)).href
) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
  });
}
