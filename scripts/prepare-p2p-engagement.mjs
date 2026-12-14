#!/usr/bin/env node
import process from "node:process";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  AgentRegistryClient,
  BatchGetDiscoverableRegistryRecordCommand,
  ListDiscoverableRegistryRecordsCommand,
} from "@aws-sdk/client-agent-registry";
import {
  AgentRegistryControlClient,
  ListTagsForResourceCommand,
} from "@aws-sdk/client-agent-registry-control";
import {
  CloudFormationClient,
  DescribeStacksCommand,
} from "@aws-sdk/client-cloudformation";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { AssumeRoleCommand, STSClient } from "@aws-sdk/client-sts";
import { fromIni } from "@aws-sdk/credential-provider-ini";

import {
  applyActivation,
  assertApprovedBuilderSelection,
  bindPortfolioAsset,
  buildArtifactBundle,
  canonicalizeJson,
  extractArtifactBundle,
  deriveActivatedEvent,
  deriveDiscoveredEvent,
  deriveFetchedEvent,
  deriveRediscoveredEvent,
  inspectCustomer,
  loadManifest,
  planActivation,
  prepareActivationWorkflow,
  preparePortfolio,
  sha256Bytes,
  stableAssetId,
  writeLocalLifecycleEvent,
} from "../packages/core/dist/index.js";
import {
  catalogRecordsFoundInMcpResponse,
  exactArtifactReferenceFromMcpRecord,
  registryRecordsFoundInMcpResponse,
  searchRegistryMcp,
} from "../integrations/aws/registry-mcp.mjs";
import { createAwsWorkflowPorts } from "../integrations/aws/workflow-ports.mjs";
export {
  catalogRecordsFoundInMcpResponse,
  exactArtifactReferenceFromMcpRecord,
  registryRecordsFoundInMcpResponse,
  searchRegistryMcp,
} from "../integrations/aws/registry-mcp.mjs";
import { createExistingCustomerFixture } from "./create-customer-fixture.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_DISCOVERY_QUERY =
  "Find approved reusable assets for procure-to-pay invoice exception resolution: AgentCore harness blueprint, triage skill, SAP OData MCP tools, P2P domain pack, evaluation suite, writeback policy, delivery guide, and tolerance decision.";

function option(name, fallback) {
  const prefix = `--${name}=`;
  const value = process.argv.slice(2).find((entry) => entry.startsWith(prefix));
  return value?.slice(prefix.length) ?? fallback;
}

function required(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing required value ${label}.`);
  }
  return value;
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${canonicalizeJson(value)}\n`, { flag: "wx" });
}

export async function retainJson(path, value) {
  const serialized = `${canonicalizeJson(value)}\n`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, serialized, { flag: "wx" });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    if ((await readFile(path, "utf8")) !== serialized) {
      throw new Error(
        `The retained builder evidence does not match the approved input: ${path}.`,
      );
    }
  }
}

async function assertEmptyOrMissing(path) {
  try {
    const details = await stat(path);
    if (!details.isDirectory() || (await readdir(path)).length > 0) {
      throw new Error(
        "The M6 workspace must be missing or an empty directory.",
      );
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

const PREPARATION_EVIDENCE_INPUTS = new Set([
  "builder-access-proof.json",
  "builder-discovery.json",
  "builder-selection-discovery.json",
  "builder-selection-approval.json",
]);

export async function assertPreparationEvidenceInputs(evidenceRoot) {
  try {
    const entries = await readdir(evidenceRoot);
    const unexpected = entries.filter(
      (entry) => !PREPARATION_EVIDENCE_INPUTS.has(entry),
    );
    if (unexpected.length > 0) {
      throw new Error(
        `The preparation evidence directory contains unexpected files: ${unexpected.join(", ")}.`,
      );
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

function stackOutputs(stack) {
  return Object.fromEntries(
    (stack.Outputs ?? []).map((output) => [
      required(output.OutputKey, "CloudFormation output key"),
      required(output.OutputValue, "CloudFormation output value"),
    ]),
  );
}

async function assumeRole(region, input, credentialLabel, sourceCredentials) {
  const response = await new STSClient({
    region,
    ...(sourceCredentials === undefined
      ? {}
      : { credentials: sourceCredentials }),
  }).send(new AssumeRoleCommand(input));
  const credentials = response.Credentials;
  if (
    credentials?.AccessKeyId === undefined ||
    credentials.SecretAccessKey === undefined ||
    credentials.SessionToken === undefined
  ) {
    throw new Error(
      `AssumeRole did not return ${credentialLabel} credentials.`,
    );
  }
  return {
    accessKeyId: credentials.AccessKeyId,
    secretAccessKey: credentials.SecretAccessKey,
    sessionToken: credentials.SessionToken,
    expiration: credentials.Expiration,
  };
}

export async function assumeConsumerRole(region, roleArn) {
  return assumeRole(
    region,
    {
      RoleArn: roleArn,
      RoleSessionName: "shape-m6-partner-consumer",
      DurationSeconds: 3_600,
    },
    "consumer",
  );
}

export async function assumeArtifactReaderRole(
  region,
  roleArn,
  externalId,
  sourceCredentials,
) {
  return assumeRole(
    region,
    {
      RoleArn: required(roleArn, "CustomerArtifactReaderRoleArn"),
      RoleSessionName: "shape-m6-customer-artifact-reader",
      DurationSeconds: 3_600,
      ExternalId: required(
        externalId,
        "artifact reader external ID; provide --artifact-reader-external-id or SHAPE_ARTIFACT_READER_EXTERNAL_ID",
      ),
    },
    "artifact reader",
    sourceCredentials,
  );
}

export function catalogNamesFoundInMcpResponse(response, preparedAssets) {
  const records = catalogRecordsFoundInMcpResponse(response);
  return preparedAssets
    .filter((asset) =>
      records.some((record) => record.name === stableAssetId(asset.template)),
    )
    .map((asset) => stableAssetId(asset.template))
    .sort();
}

/** Ranked MCP results are not a dependency closure; fetch missing exact metadata through MCP. */
export async function completeMcpSelection(records, selectedRefs, search) {
  const byRef = new Map(
    records.map((record) => [
      `${record.name.slice(6)}@${record.recordVersion}`,
      record,
    ]),
  );
  const additionalLiveMetadataQueries = [];
  for (const assetRef of selectedRefs) {
    if (byRef.has(assetRef)) continue;
    const query = `Find the exact approved asset ${assetRef} and its delivery metadata.`;
    const matches = (await search(query)).filter(
      (record) =>
        record.name === `shape.${assetRef.split("@")[0]}` &&
        record.recordVersion === assetRef.split("@")[1] &&
        record.status === "APPROVED",
    );
    if (matches.length !== 1)
      throw new Error(
        `Live Registry MCP did not return one exact approved dependency ${assetRef}.`,
      );
    byRef.set(assetRef, matches[0]);
    additionalLiveMetadataQueries.push({ assetRef, query });
  }
  return { records: [...byRef.values()], additionalLiveMetadataQueries };
}

async function listDiscoverable(client, registryId) {
  const records = [];
  let nextToken;
  do {
    const response = await client.send(
      new ListDiscoverableRegistryRecordsCommand({
        registryId,
        maxResults: 100,
        nextToken,
      }),
    );
    records.push(...(response.registryRecords ?? []));
    nextToken = response.nextToken;
  } while (nextToken !== undefined);
  return records;
}

async function bodyBytes(body) {
  if (body === undefined) throw new Error("S3 returned no artifact body.");
  return body.transformToByteArray();
}

function exactArtifactReference(record, tags) {
  if (record.recordType === "CUSTOM") {
    const data = record.descriptors?.custom?.data;
    if (typeof data !== "string") {
      throw new Error("CUSTOM Registry record omitted its asset descriptor.");
    }
    const asset = JSON.parse(data);
    if (asset.version !== record.recordVersion) {
      throw new Error(
        "CUSTOM Registry descriptor version does not match its record version.",
      );
    }
  }
  return {
    bucket: required(tags?.["shape:artifact-bucket"], "artifact bucket"),
    key: required(tags?.["shape:artifact-key"], "artifact key"),
    versionId: required(
      tags?.["shape:artifact-version-id"],
      "artifact version",
    ),
    digest: required(tags?.["shape:artifact-sha256"], "artifact digest"),
  };
}

export function assertMcpArtifactBoundary(
  ref,
  artifact,
  { expectedBucket, preparedDigest, approvedDigest },
) {
  if (
    artifact.bucket !== expectedBucket ||
    artifact.digest !== preparedDigest ||
    artifact.digest !== approvedDigest ||
    !artifact.key.startsWith("artifacts/") ||
    artifact.key.includes("..")
  ) {
    throw new Error(`${ref} failed its Registry MCP artifact boundary check.`);
  }
}

export function createScopedAwsClients(
  region,
  registryCredentials,
  artifactCredentials,
) {
  const registryConfig =
    registryCredentials === undefined
      ? { region }
      : { region, credentials: registryCredentials };
  return {
    discovery: new AgentRegistryClient(registryConfig),
    control: new AgentRegistryControlClient(registryConfig),
    s3: new S3Client({
      region,
      credentials: artifactCredentials,
    }),
  };
}

export function resolveEngagementAccessInput(options) {
  const directInputs = [
    options.registryId,
    options.artifactBucket,
    options.artifactReaderRoleArn,
  ];
  const directInputCount = directInputs.filter(
    (value) => typeof value === "string" && value.length > 0,
  ).length;
  if (directInputCount !== 0 && directInputCount !== directInputs.length) {
    throw new Error(
      "Customer-context access requires --registry-id, --artifact-bucket, and --artifact-reader-role-arn together.",
    );
  }
  return directInputCount === directInputs.length
    ? {
        mode: "CUSTOMER_DIRECT",
        registryId: required(options.registryId, "registry ID"),
        artifactBucket: required(options.artifactBucket, "artifact bucket"),
        artifactReaderRoleArn: required(
          options.artifactReaderRoleArn,
          "artifact reader role ARN",
        ),
      }
    : { mode: "PARTNER_STACK" };
}

export function withNativeToolCatalogPlacement(recipe, selectedRefs) {
  const matches = selectedRefs.filter((ref) =>
    ref.startsWith("mcp.sap-odata-p2p@"),
  );
  if (matches.length !== 1)
    throw new Error(
      "Native activation requires one exact selected P2P MCP asset.",
    );
  const targetPath = "integrations/sap-odata-p2p/registry/tools.json";
  if (
    recipe.placements.some((placement) => placement.targetPath === targetPath)
  )
    throw new Error(
      "Review the existing native tool-catalog placement instead of replacing it.",
    );
  return {
    ...recipe,
    recipeId: `${recipe.recipeId}.native`,
    description:
      "Extend the existing customer AgentCore harness with selected P2P assets and its reviewed MCP tool catalog. Preserve customer controls; stage collisions for review and keep the original blueprint recipe unchanged.",
    placements: [
      ...recipe.placements,
      {
        assetRef: matches[0],
        sourcePath: "registry/tools.json",
        targetPath,
        strategy: "COPY",
        onConflict: "STAGE_FOR_REVIEW",
      },
    ],
  };
}

function validateSelection(selection, preparedByRef) {
  if (
    selection.schemaVersion !== "shape.reference-selection.v1" ||
    selection.mode !== "EXTEND" ||
    !Array.isArray(selection.selectedAssetRefs)
  ) {
    throw new Error("The reference selection file is invalid.");
  }
  const refs = [...new Set(selection.selectedAssetRefs)];
  if (refs.length !== selection.selectedAssetRefs.length) {
    throw new Error("The reference selection contains duplicate asset refs.");
  }
  const unknown = refs.filter((ref) => !preparedByRef.has(ref));
  if (unknown.length > 0) {
    throw new Error(
      `The reference selection contains unknown exact refs: ${unknown.join(", ")}.`,
    );
  }
  return refs;
}

function selectionFromBuilderApproval(discovery, approval) {
  assertApprovedBuilderSelection(discovery, approval);
  return {
    schemaVersion: "shape.reference-selection.v1",
    useCaseAlias: approval.useCaseAlias,
    mode: approval.mode,
    selectedAssetRefs: approval.selectedAssetRefs,
    confirmedByAlias: approval.approvedByAlias,
    selectionRationale:
      "The FDE approved these exact Registry versions through MCP form elicitation.",
    builderDiscoveryId: discovery.discoveryId,
    builderSelectionId: approval.selectionId,
  };
}

function stableAssetIdentity(ref) {
  const separator = ref.lastIndexOf("@");
  if (separator <= 0) {
    throw new Error(`Invalid exact asset reference ${ref}.`);
  }
  return ref.slice(0, separator);
}

export function applySelectionOverrides(recipe, selection, selectedRefs) {
  const overrides = selection.assetRefOverrides ?? {};
  const entries = Object.entries(overrides);
  if (entries.length === 0) return recipe;
  const selected = new Set(selectedRefs);
  const recipeRefs = new Set([
    ...recipe.components.map((component) => component.assetRef),
    ...recipe.placements.map((placement) => placement.assetRef),
  ]);
  for (const [sourceRef, targetRef] of entries) {
    if (
      !recipeRefs.has(sourceRef) ||
      !selected.has(targetRef) ||
      stableAssetIdentity(sourceRef) !== stableAssetIdentity(targetRef)
    ) {
      throw new Error(
        "Asset version overrides must replace one recipe ref with an explicitly selected version of the same stable asset.",
      );
    }
  }
  const replace = (ref) => overrides[ref] ?? ref;
  return {
    ...recipe,
    components: recipe.components.map((component) => ({
      ...component,
      assetRef: replace(component.assetRef),
    })),
    placements: recipe.placements.map((placement) => ({
      ...placement,
      assetRef: replace(placement.assetRef),
    })),
  };
}

/**
 * P2P supplies only its verified recipe placement choices. Registry refresh,
 * pinned artifact verification, extraction, inspection and planning are owned
 * by the maintained workflow, not reimplemented by the recording adapter.
 */
export async function prepareP2PActivationWorkflow(
  input,
  ports,
  { selection, nativeToolCatalog = false },
) {
  const selectedRefs = input.selectionApproval.selectedAssetRefs;
  const blueprintRefs = selectedRefs.filter((ref) =>
    ref.startsWith("harness-blueprint.p2p-exception-resolution@"),
  );
  if (blueprintRefs.length !== 1)
    throw new Error(
      "The selected assets must contain one exact P2P blueprint.",
    );
  return prepareActivationWorkflow(
    {
      ...input,
      recipeSource: {
        assetRef: blueprintRefs[0],
        path: "recipes/extend.json",
      },
    },
    {
      ...ports,
      transformRecipe({ recipe }) {
        const selectedRecipe = applySelectionOverrides(
          recipe,
          selection,
          selectedRefs,
        );
        return nativeToolCatalog
          ? withNativeToolCatalogPlacement(selectedRecipe, selectedRefs)
          : selectedRecipe;
      },
    },
  );
}

function p2pInspection(selection) {
  return {
    allowlist: [
      ".github/workflows/*.yml",
      "README.md",
      "package.json",
      "agentcore/**/*.json",
      "app/**/*.py",
      "evaluations/**/*.json",
      "infra/**/*.ts",
      "skills/**/*.md",
    ],
    confirmedByAlias: selection.confirmedByAlias,
    useCaseAlias: selection.useCaseAlias,
    declared: {
      integrationEndpoints: [
        {
          alias: "customer-sap-p2p",
          interface: "REST",
          capabilityAliases: [
            "invoice-read",
            "purchase-order-read",
            "goods-receipt-read",
            "approval-bound-note-write",
          ],
          confidence: "DECLARED",
        },
      ],
      customerRules: [
        {
          ruleId: "customer-controls-remain-authoritative",
          statement:
            "Existing customer release, identity, network, policy, and evaluation controls remain authoritative.",
          confidence: "DECLARED",
        },
      ],
    },
  };
}

async function fetchSelectedAssets({
  selectedRefs,
  preparedByRef,
  registryId,
  expectedBucket,
  region,
  registryCredentials,
  artifactCredentials,
  artifactsRoot,
  fetchedAt,
  podAlias,
  engagementRef,
  eventSource,
  mcpRecords,
  builderDiscovery,
}) {
  const { discovery, control, s3 } = createScopedAwsClients(
    region,
    registryCredentials,
    artifactCredentials,
  );
  let selectedSummaries;
  let fullByName;
  if (mcpRecords !== undefined) {
    const exactMcpRecords = new Map(
      mcpRecords.map((record) => [
        `${record.name}@${record.recordVersion}`,
        record,
      ]),
    );
    selectedSummaries = selectedRefs.map((ref) => {
      const prepared = preparedByRef.get(ref);
      const record = exactMcpRecords.get(
        `${stableAssetId(prepared.template)}@${prepared.template.version}`,
      );
      if (
        record === undefined ||
        record.status !== "APPROVED" ||
        record.recordType !== prepared.template.recordType
      ) {
        throw new Error(
          `${ref} is not available as the selected approved version through Registry MCP.`,
        );
      }
      return record;
    });
    fullByName = new Map(
      selectedSummaries.map((record) => [record.name, record]),
    );
  } else {
    const summaries = await listDiscoverable(discovery, registryId);
    const byName = new Map(
      summaries.map((record) => [required(record.name, "record name"), record]),
    );
    selectedSummaries = selectedRefs.map((ref) => {
      const prepared = preparedByRef.get(ref);
      const summary = byName.get(stableAssetId(prepared.template));
      if (
        summary === undefined ||
        summary.status !== "APPROVED" ||
        summary.recordVersion !== prepared.template.version ||
        summary.recordType !== prepared.template.recordType
      ) {
        throw new Error(
          `${ref} is not available as the selected approved version.`,
        );
      }
      return summary;
    });

    const batch = await discovery.send(
      new BatchGetDiscoverableRegistryRecordCommand({
        entries: [
          {
            registryId,
            recordIds: selectedSummaries.map((record) =>
              required(record.recordId, "recordId"),
            ),
          },
        ],
      }),
    );
    if ((batch.errors ?? []).length > 0) {
      throw new Error("Registry could not return every selected exact asset.");
    }
    fullByName = new Map(
      (batch.registryRecords ?? []).map((record) => [
        required(record.name, "record name"),
        record,
      ]),
    );
  }

  const selectedAssets = [];
  const safeFacts = [];
  const fetchedEvents = [];
  for (const ref of selectedRefs) {
    const prepared = preparedByRef.get(ref);
    const name = stableAssetId(prepared.template);
    const summary = selectedSummaries.find((entry) => entry.name === name);
    if (summary === undefined || !fullByName.has(name)) {
      throw new Error(`Registry retrieval omitted ${ref}.`);
    }
    const fullRecord = fullByName.get(name);
    if (fullRecord === undefined) {
      throw new Error(`Registry retrieval omitted ${ref}.`);
    }
    let artifact;
    if (mcpRecords !== undefined) {
      artifact = exactArtifactReferenceFromMcpRecord(fullRecord);
    } else {
      const recordArn = required(summary.recordArn, "recordArn");
      const tags = (
        await control.send(
          new ListTagsForResourceCommand({ resourceArn: recordArn }),
        )
      ).tags;
      artifact = exactArtifactReference(fullRecord, tags);
    }
    const { bucket, key, versionId, digest } = artifact;
    const approvedCandidate = builderDiscovery?.candidates?.find(
      (candidate) => candidate.assetRef === ref,
    );
    if (mcpRecords !== undefined) {
      if (approvedCandidate === undefined) {
        throw new Error(
          `${ref} was not bound into the approved builder discovery receipt.`,
        );
      }
      assertMcpArtifactBoundary(ref, artifact, {
        expectedBucket,
        preparedDigest: prepared.digest,
        approvedDigest: approvedCandidate.artifactDigest,
      });
    } else if (
      bucket !== expectedBucket ||
      digest !== prepared.digest ||
      !key.startsWith("artifacts/") ||
      key.includes("..")
    ) {
      throw new Error(`${ref} failed its Registry artifact boundary check.`);
    }

    const object = await s3.send(
      new GetObjectCommand({ Bucket: bucket, Key: key, VersionId: versionId }),
    );
    if (object.VersionId !== versionId) {
      throw new Error(`${ref} returned a different immutable object version.`);
    }
    const bytes = await bodyBytes(object.Body);
    if (sha256Bytes(bytes) !== digest) {
      throw new Error(`${ref} failed immutable bundle verification.`);
    }
    const bundle = JSON.parse(new TextDecoder().decode(bytes));
    const artifactRoot = join(
      artifactsRoot,
      ref.replaceAll(/[^a-zA-Z0-9._-]/g, "_"),
    );
    await extractArtifactBundle(bundle, artifactRoot);
    if ((await buildArtifactBundle(artifactRoot)).digest !== digest) {
      throw new Error(`${ref} failed extracted-directory verification.`);
    }
    selectedAssets.push({
      asset: bindPortfolioAsset(prepared, { bucket, key, versionId }),
      artifactRoot,
      explicitlySelected: true,
    });
    fetchedEvents.push(
      deriveFetchedEvent({
        assetRef: ref,
        fetchedAt,
        podAlias,
        engagementRef,
        source: eventSource,
        artifact: { bucket, key, versionId, digest, bytes },
      }),
    );
    safeFacts.push({
      assetRef: ref,
      recordType: prepared.template.recordType,
      status: "APPROVED",
      digestVerified: true,
      exactVersionRetrieved: true,
    });
  }
  return { selectedAssets, safeFacts, fetchedEvents, selectedSummaries };
}

export async function prepareP2PEngagement(options, dependencies = {}) {
  const workspace = resolve(options.workspace);
  const suppliedCustomerRepository =
    typeof options.customerRepository === "string" &&
    options.customerRepository.length > 0
      ? resolve(options.customerRepository)
      : undefined;
  if (suppliedCustomerRepository === undefined) {
    await assertEmptyOrMissing(workspace);
  } else {
    const details = await stat(suppliedCustomerRepository);
    if (!details.isDirectory()) {
      throw new Error("The supplied customer repository is not a directory.");
    }
    await Promise.all(
      [join(workspace, "partner-assets"), join(workspace, ".shape")].map(
        assertEmptyOrMissing,
      ),
    );
    await assertPreparationEvidenceInputs(join(workspace, "evidence"));
  }
  await mkdir(workspace, { recursive: true });

  let builderDiscovery;
  let builderApproval;
  let selection;
  if (options.discoveryReceipt && options.selectionApproval) {
    if (options.planOnly !== true) {
      throw new Error(
        "Coding-agent activation requires --plan-only so the FDE can approve the exact plan before SHAPE applies it.",
      );
    }
    builderDiscovery = await readJson(resolve(options.discoveryReceipt));
    builderApproval = await readJson(resolve(options.selectionApproval));
    selection = selectionFromBuilderApproval(builderDiscovery, builderApproval);
  } else {
    if (options.planOnly === true) {
      throw new Error(
        "Coding-agent plan mode requires both a discovery receipt and a selection approval.",
      );
    }
    const selectionPath = resolve(repositoryRoot, options.selection);
    selection = await readJson(selectionPath);
  }
  const access = resolveEngagementAccessInput(options);
  const workflowPreparation =
    builderDiscovery !== undefined && access.mode === "CUSTOMER_DIRECT";
  // Historical file-selected P2P samples retain their explicit primitive path.
  // A workflow failure never falls back to those local portfolio templates.
  const prepared = workflowPreparation
    ? []
    : await preparePortfolio(resolve(repositoryRoot, options.portfolio));
  const preparedByRef = new Map(
    prepared.map((asset) => [asset.assetRef, asset]),
  );
  const selectedRefs = workflowPreparation
    ? selection.selectedAssetRefs
    : validateSelection(selection, preparedByRef);

  let registryId;
  let expectedBucket;
  let artifactReaderRoleArn;
  let registryCredentials;
  let artifactCredentials;
  let workflowPorts;
  if (access.mode === "CUSTOMER_DIRECT") {
    const artifactReaderExternalId = required(
      options.artifactReaderExternalId,
      "artifact reader external ID; provide --artifact-reader-external-id or SHAPE_ARTIFACT_READER_EXTERNAL_ID",
    );
    registryId = access.registryId;
    expectedBucket = access.artifactBucket;
    artifactReaderRoleArn = access.artifactReaderRoleArn;
    if (workflowPreparation) {
      const catalogProfile = required(
        options.catalogProfile ?? process.env.AWS_PROFILE,
        "explicit customer catalog AWS profile",
      );
      registryCredentials =
        dependencies.catalogCredentials ?? fromIni({ profile: catalogProfile });
      workflowPorts =
        dependencies.workflowPorts ??
        createAwsWorkflowPorts({
          region: options.region,
          registryId,
          catalogProfile,
          artifactReaderRoleArn,
          artifactReaderExternalId,
          artifactBucket: expectedBucket,
        });
    } else {
      registryCredentials = undefined;
      artifactCredentials = await assumeArtifactReaderRole(
        options.region,
        artifactReaderRoleArn,
        artifactReaderExternalId,
      );
    }
  } else {
    const cloudFormation = new CloudFormationClient({
      region: options.region,
    });
    const response = await cloudFormation.send(
      new DescribeStacksCommand({ StackName: options.stackName }),
    );
    const stack = response.Stacks?.[0];
    if (stack === undefined) {
      throw new Error(
        `CloudFormation stack ${options.stackName} was not found.`,
      );
    }
    const outputs = stackOutputs(stack);
    registryId = required(outputs.RegistryId, "RegistryId");
    expectedBucket = required(outputs.ArtifactBucketName, "ArtifactBucketName");
    registryCredentials = await assumeConsumerRole(
      options.region,
      required(outputs.ConsumerRoleArn, "ConsumerRoleArn"),
    );
    artifactCredentials = await assumeRole(
      options.region,
      {
        RoleArn: required(
          outputs.PortfolioArtifactReaderRoleArn,
          "PortfolioArtifactReaderRoleArn",
        ),
        RoleSessionName: "shape-partner-artifact-reader",
        DurationSeconds: 3_600,
      },
      "partner artifact reader",
    );
  }

  const mcpResponse = await (dependencies.search ?? searchRegistryMcp)({
    region: options.region,
    registryId,
    credentials: registryCredentials,
    query: options.discoveryQuery,
  });
  const mcpRecords = catalogRecordsFoundInMcpResponse(mcpResponse);
  let fullMcpRecords = registryRecordsFoundInMcpResponse(mcpResponse);
  let additionalLiveMetadataQueries = [];
  const mcpMatches = workflowPreparation
    ? mcpRecords
        .filter((record) =>
          selectedRefs.some(
            (ref) => record.name === `shape.${ref.split("@")[0]}`,
          ),
        )
        .map((record) => record.name)
        .sort()
    : catalogNamesFoundInMcpResponse(mcpResponse, prepared);
  if (mcpMatches.length === 0) {
    throw new Error(
      "Registry MCP search returned no selected P2P catalog names.",
    );
  }
  if (access.mode === "CUSTOMER_DIRECT" && fullMcpRecords.length === 0) {
    throw new Error(
      "Registry MCP search returned no approved locator-bearing records.",
    );
  }
  if (
    !workflowPreparation &&
    access.mode === "CUSTOMER_DIRECT" &&
    builderDiscovery !== undefined
  ) {
    const complete = await completeMcpSelection(
      fullMcpRecords,
      selectedRefs,
      async (query) =>
        registryRecordsFoundInMcpResponse(
          await searchRegistryMcp({
            region: options.region,
            registryId,
            credentials: registryCredentials,
            query,
          }),
        ),
    );
    fullMcpRecords = complete.records;
    additionalLiveMetadataQueries = complete.additionalLiveMetadataQueries;
  }

  const artifactsRoot = join(workspace, "partner-assets");
  const customerRepository =
    suppliedCustomerRepository ?? join(workspace, "customer-repository");
  const fixture =
    suppliedCustomerRepository === undefined
      ? await createExistingCustomerFixture(customerRepository)
      : { commitCount: undefined };
  const inputs = {
    "existing-runtime-alias": "customer-agentcore-runtime",
    "aws-region": options.region,
    "sap-profile-alias": "customer-sap-p2p",
    "sap-credential-reference": "customer-managed-credential-reference",
  };
  let selectedAssets;
  let safeFacts;
  let selectedSummaries;
  let baseline;
  let recipe;
  let plan;
  let workflowArtifactVerificationDigest;
  const fetchedEvents = [];
  if (workflowPreparation) {
    const observations = new Map();
    const fetchedObservations = [];
    const preparedActivation = await prepareP2PActivationWorkflow(
      {
        discovery: builderDiscovery,
        selectionApproval: builderApproval,
        repoRoot: customerRepository,
        artifactsRoot,
        inspection: p2pInspection(selection),
        mode: "EXTEND",
        inputs,
      },
      {
        async getApprovedRecord(ref) {
          const record = await workflowPorts.getApprovedRecord(ref);
          observations.set(ref, record);
          additionalLiveMetadataQueries.push({
            assetRef: ref,
            query: `Find the exact approved asset ${ref} and its delivery metadata.`,
          });
          return record;
        },
        async getArtifact(reference) {
          const artifact = await workflowPorts.getArtifact(reference);
          const observation = [...observations.entries()].find(
            ([, record]) =>
              canonicalizeJson(exactArtifactReferenceFromMcpRecord(record)) ===
              canonicalizeJson(reference),
          );
          if (!observation)
            throw new Error(
              "Fetched artifact was not refreshed through approved Registry metadata.",
            );
          fetchedObservations.push({ assetRef: observation[0], artifact });
          return artifact;
        },
      },
      {
        selection,
        nativeToolCatalog: options.nativeToolCatalog === true,
      },
    );
    ({
      selectedAssets,
      baseline,
      recipe,
      plan,
      artifactVerificationDigest: workflowArtifactVerificationDigest,
    } = preparedActivation);
    for (const observation of fetchedObservations) {
      fetchedEvents.push(
        deriveFetchedEvent({
          ...observation,
          fetchedAt: options.fetchedAt,
          podAlias: options.podAlias,
          engagementRef: options.engagementRef,
          source: "SHAPE_CLI",
        }),
      );
    }
    selectedSummaries = selectedRefs.map((ref) => observations.get(ref));
    safeFacts = selectedAssets.map(({ asset }) => ({
      assetRef: `${asset.kind.toLowerCase().replaceAll("_", "-")}.${asset.name}@${asset.version}`,
      recordType: asset.recordType,
      status: "APPROVED",
      digestVerified: true,
      exactVersionRetrieved: true,
    }));
  } else {
    // Compatibility for the historical, explicitly file-selected reference
    // samples. This branch is never selected because a workflow failed.
    await mkdir(artifactsRoot);
    const fetched = await fetchSelectedAssets({
      selectedRefs,
      preparedByRef,
      registryId,
      expectedBucket,
      region: options.region,
      registryCredentials,
      artifactCredentials,
      artifactsRoot,
      fetchedAt: options.fetchedAt,
      podAlias: options.podAlias,
      engagementRef: options.engagementRef,
      eventSource: "SHAPE_CLI",
      ...(access.mode === "CUSTOMER_DIRECT"
        ? { mcpRecords: fullMcpRecords, builderDiscovery }
        : {}),
    });
    ({ selectedAssets, safeFacts, selectedSummaries } = fetched);
    fetchedEvents.push(...fetched.fetchedEvents);
    baseline = inspectCustomer({
      repoRoot: customerRepository,
      ...p2pInspection(selection),
    });
    const blueprint = selectedAssets.find(
      (entry) =>
        entry.asset.name === "p2p-exception-resolution" &&
        entry.asset.kind === "HARNESS_BLUEPRINT",
    );
    if (!blueprint)
      throw new Error("The selected assets do not contain the P2P blueprint.");
    const sourceRecipe = await readJson(
      join(blueprint.artifactRoot, "recipes/extend.json"),
    );
    const selectedRecipe = applySelectionOverrides(
      sourceRecipe,
      selection,
      selectedRefs,
    );
    recipe =
      options.nativeToolCatalog === true
        ? withNativeToolCatalogPlacement(selectedRecipe, selectedRefs)
        : selectedRecipe;
    plan = await planActivation({
      repoRoot: customerRepository,
      baseline,
      selectedAssets,
      recipe,
      mode: "EXTEND",
      inputs,
    });
  }

  const evidenceRoot = join(workspace, "evidence");
  const eventRoot = join(evidenceRoot, "events");
  const rediscoveredRefs = new Set(selection.rediscoveredAssetRefs ?? []);
  if ([...rediscoveredRefs].some((ref) => !selectedRefs.includes(ref))) {
    throw new Error(
      "Rediscovered asset refs must be part of the exact human selection.",
    );
  }
  for (const ref of rediscoveredRefs) {
    const preparedAsset = preparedByRef.get(ref);
    if (
      !mcpRecords.some(
        (record) =>
          record.name === stableAssetId(preparedAsset.template) &&
          record.recordVersion === preparedAsset.template.version,
      )
    ) {
      throw new Error(
        `Registry MCP did not return the exact rediscovered version ${ref}.`,
      );
    }
  }
  const registryEvents = selectedSummaries.map((summary, index) => {
    const assetRef = selectedRefs[index];
    const fact = {
      assetRef: selectedRefs[index],
      occurredAt: options.discoveredAt,
      podAlias: options.podAlias,
      engagementRef: options.engagementRef,
      source: "SHAPE_MCP",
      status: "APPROVED",
      recordVersion: required(summary.recordVersion, "recordVersion"),
    };
    return rediscoveredRefs.has(assetRef)
      ? deriveRediscoveredEvent(fact)
      : deriveDiscoveredEvent(fact);
  });
  for (const event of [...registryEvents, ...fetchedEvents]) {
    await writeLocalLifecycleEvent(eventRoot, event);
  }
  await writeJson(join(evidenceRoot, "registry-mcp-discovery.json"), {
    schemaVersion: "shape.m6-registry-discovery.v1",
    ...(builderDiscovery === undefined
      ? {}
      : { intentDigest: builderDiscovery.intentDigest }),
    tool: "search_discoverable_registry_records",
    matchedCatalogNames: mcpMatches,
    additionalLiveMetadataQueries,
    exactVersionsValidatedSeparately: true,
    rawPromptStored: false,
    rawResponseStored: false,
  });
  await writeJson(join(evidenceRoot, "exact-selection.json"), {
    ...selection,
    assets: safeFacts,
  });
  if (builderDiscovery !== undefined && builderApproval !== undefined) {
    const originalDiscoveryPath = join(evidenceRoot, "builder-discovery.json");
    const originalDiscovery = await readJson(originalDiscoveryPath).catch(
      (error) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      },
    );
    await retainJson(
      originalDiscovery &&
        canonicalizeJson(originalDiscovery) !==
          canonicalizeJson(builderDiscovery)
        ? join(evidenceRoot, "builder-selection-discovery.json")
        : originalDiscoveryPath,
      builderDiscovery,
    );
    await retainJson(
      join(evidenceRoot, "builder-selection-approval.json"),
      builderApproval,
    );
  }
  await writeJson(join(evidenceRoot, "customer-baseline.json"), baseline);
  await writeJson(join(evidenceRoot, "activation-plan.json"), plan);
  await writeJson(
    join(evidenceRoot, "effective-activation-recipe.json"),
    recipe,
  );
  await writeJson(join(workspace, ".shape/private/activation-input.json"), {
    selectedAssets,
    recipe,
    selection,
    ...(workflowArtifactVerificationDigest
      ? { workflowArtifactVerificationDigest }
      : {}),
  });
  if (options.planOnly === true) {
    await writeJson(join(evidenceRoot, "preparation-summary.json"), {
      schemaVersion: "shape.m6-preparation-summary.v1",
      ...(fixture.commitCount === undefined
        ? { existingCustomerRepositorySupplied: true }
        : { fixtureCommitCount: fixture.commitCount }),
      selectedAssetCount: selectedAssets.length,
      mcpMatchedAssetCount: mcpMatches.length,
      additionalLiveMetadataQueries,
      planId: plan.planId,
      planMode: plan.mode,
      actionCounts: Object.fromEntries(
        [...new Set(plan.actions.map((action) => action.classification))]
          .sort()
          .map((classification) => [
            classification,
            plan.actions.filter(
              (action) => action.classification === classification,
            ).length,
          ]),
      ),
      activationApplied: false,
      preparationMechanism: workflowPreparation
        ? "SHAPE_WORKFLOW"
        : "P2P_REFERENCE_PRIMITIVES",
      ...(workflowArtifactVerificationDigest
        ? { workflowArtifactVerificationDigest }
        : {}),
      customerRepository: "customer-repository",
      evidenceDirectory: "evidence",
      rawCustomerEvidencePublished: false,
      lifecycleEventCount: registryEvents.length + fetchedEvents.length,
    });
    return {
      workspace,
      customerRepository,
      plan,
      selectedAssetCount: selectedAssets.length,
      mcpMatchedAssetCount: mcpMatches.length,
      additionalLiveMetadataQueries,
      lifecycleEventCount: registryEvents.length + fetchedEvents.length,
    };
  }
  const applyResult = await applyActivation({
    repoRoot: customerRepository,
    plan,
    recipe,
    selectedAssets,
    confirm: true,
    activatedAt: options.activatedAt,
    actorAlias: selection.confirmedByAlias,
    executionMode: "AUTOMATION",
  });
  const manifest = await loadManifest(customerRepository);
  const activatedEvents = manifest.entries
    .filter(
      (entry) =>
        entry.planId === plan.planId && entry.state !== "CONFLICT_STAGED",
    )
    .map((entry) =>
      deriveActivatedEvent(entry, plan, {
        podAlias: options.podAlias,
        engagementRef: options.engagementRef,
        source: "SHAPE_MCP",
      }),
    );
  for (const event of activatedEvents) {
    await writeLocalLifecycleEvent(eventRoot, event);
  }
  await writeJson(join(evidenceRoot, "apply-result.json"), applyResult);
  await writeJson(join(evidenceRoot, "preparation-summary.json"), {
    schemaVersion: "shape.m6-preparation-summary.v1",
    ...(fixture.commitCount === undefined
      ? { existingCustomerRepositorySupplied: true }
      : { fixtureCommitCount: fixture.commitCount }),
    selectedAssetCount: selectedAssets.length,
    mcpMatchedAssetCount: mcpMatches.length,
    additionalLiveMetadataQueries,
    planId: plan.planId,
    planMode: plan.mode,
    actionCounts: Object.fromEntries(
      [...new Set(plan.actions.map((action) => action.classification))]
        .sort()
        .map((classification) => [
          classification,
          plan.actions.filter(
            (action) => action.classification === classification,
          ).length,
        ]),
    ),
    writtenFileCount: applyResult.written.length,
    stagedFileCount: applyResult.staged.length,
    customerRepository: "customer-repository",
    evidenceDirectory: "evidence",
    rawCustomerEvidencePublished: false,
    lifecycleEventCount:
      registryEvents.length + fetchedEvents.length + activatedEvents.length,
  });

  return {
    workspace,
    customerRepository,
    plan,
    applyResult,
    selectedAssetCount: selectedAssets.length,
    mcpMatchedAssetCount: mcpMatches.length,
    lifecycleEventCount:
      registryEvents.length + fetchedEvents.length + activatedEvents.length,
  };
}

async function main() {
  const result = await prepareP2PEngagement({
    region: option("region", process.env.AWS_REGION ?? "us-west-2"),
    stackName: option("stack-name", "ShapePartnerPortfolio"),
    registryId: option("registry-id"),
    artifactBucket: option("artifact-bucket"),
    artifactReaderRoleArn: option("artifact-reader-role-arn"),
    catalogProfile: option("catalog-profile", process.env.AWS_PROFILE),
    portfolio: option("portfolio", "assets/p2p/portfolio.json"),
    selection: option("selection", "reference/p2p/m6-selection.json"),
    discoveryReceipt: option("discovery-receipt"),
    selectionApproval: option("selection-approval"),
    planOnly: process.argv.slice(2).includes("--plan-only"),
    nativeToolCatalog: process.argv.slice(2).includes("--native-tool-catalog"),
    workspace: option("workspace", ".shape/work/m6"),
    customerRepository: option("customer-repository"),
    discoveryQuery: option("discovery-query", DEFAULT_DISCOVERY_QUERY),
    artifactReaderExternalId: option(
      "artifact-reader-external-id",
      process.env.SHAPE_ARTIFACT_READER_EXTERNAL_ID,
    ),
    activatedAt: option("activated-at", new Date().toISOString()),
    discoveredAt: option("discovered-at", new Date().toISOString()),
    fetchedAt: option("fetched-at", new Date().toISOString()),
    podAlias: option("pod-alias", "pod-alpha"),
    engagementRef: option("engagement-ref", "eng-demo0001"),
  });
  process.stdout.write(
    `${JSON.stringify(
      {
        status: "PREPARED",
        selectedAssetCount: result.selectedAssetCount,
        mcpMatchedAssetCount: result.mcpMatchedAssetCount,
        planId: result.plan.planId,
        ...(result.applyResult === undefined
          ? { activationApplied: false }
          : {
              activationApplied: true,
              writtenFileCount: result.applyResult.written.length,
              stagedFileCount: result.applyResult.staged.length,
            }),
        lifecycleEventCount: result.lifecycleEventCount,
        workspace: result.workspace,
      },
      null,
      2,
    )}\n`,
  );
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
