import { fromIni } from "@aws-sdk/credential-provider-ini";
import { AssumeRoleCommand, STSClient } from "@aws-sdk/client-sts";
import {
  GetBucketVersioningCommand,
  GetObjectCommand,
  GetPublicAccessBlockCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  AgentRegistryControlClient,
  GetRegistryRecordCommand,
} from "@aws-sdk/client-agent-registry-control";
import {
  canonicalizeJson,
  artifactResourceLimits,
  assertArtifactLimit,
  fetchExactS3Artifact,
  RegistryCurator,
  RegistryPublisher,
  sha256Bytes,
} from "../../packages/core/dist/index.js";
import {
  exactArtifactReferenceFromMcpRecord,
  registryRecordsFoundInMcpResponse,
  searchRegistryMcp,
} from "./registry-mcp.mjs";

function required(value, label) {
  if (typeof value !== "string" || !value.trim())
    throw new Error(`Configure ${label} explicitly.`);
  return value;
}

function sourceProvider(profile, dependencies) {
  // A missing named profile must fail, not fall through to web identity or IMDS.
  return (dependencies.credentialProvider ?? fromIni)({
    profile: required(profile, "AWS profile"),
  });
}

/** Credentials remain in memory and renew before expiry; no profile or key is persisted. */
function assumedProvider(configuration, source, dependencies) {
  let credentials;
  let pending;
  return async () => {
    if (
      credentials &&
      credentials.expiration &&
      credentials.expiration.getTime() > Date.now() + 60000
    )
      return credentials;
    if (!pending) {
      pending = (async () => {
        const sts = (
          dependencies.createStsClient ?? ((options) => new STSClient(options))
        )({
          region: configuration.region,
          credentials: source,
        });
        const response = await sts.send(
          new AssumeRoleCommand({
            RoleArn: configuration.roleArn,
            RoleSessionName: configuration.sessionName,
            DurationSeconds: 3600,
            ...(configuration.externalId
              ? { ExternalId: configuration.externalId }
              : {}),
          }),
        );
        const value = response.Credentials;
        if (
          !value?.AccessKeyId ||
          !value.SecretAccessKey ||
          !value.SessionToken
        )
          throw new Error(
            "The configured AWS role returned incomplete credentials.",
          );
        credentials = {
          accessKeyId: value.AccessKeyId,
          secretAccessKey: value.SecretAccessKey,
          sessionToken: value.SessionToken,
          ...(value.Expiration
            ? { expiration: new Date(value.Expiration) }
            : {}),
        };
        return credentials;
      })();
    }
    try {
      return await pending;
    } finally {
      pending = undefined;
    }
  };
}

function assertArtifactScope(reference, config) {
  const bucket = required(config.artifactBucket, "artifactBucket");
  const prefix = config.artifactPrefix ?? "artifacts/";
  if (
    typeof prefix !== "string" ||
    !prefix ||
    typeof reference.key !== "string" ||
    !reference.key.startsWith(prefix) ||
    reference.key.split(/[\\/]/).includes("..") ||
    reference.key.includes("\\") ||
    reference.bucket !== bucket
  )
    throw new Error(
      "The artifact lies outside the configured reader's bucket/prefix scope.",
    );
}

/**
 * @typedef {Object} AwsWorkflowConfiguration
 * @property {string} region Host-bound AWS Region.
 * @property {string} registryId Host-bound shared Registry ID.
 * @property {string} catalogProfile Explicit customer AWS profile; unresolved profiles fail.
 * @property {string} [catalogReaderRoleArn] Optional approved catalog-only role.
 * @property {string} [artifactProfile] Explicit artifact-only profile, mutually exclusive with reader role.
 * @property {string} [artifactReaderRoleArn] Separate approved role for immutable artifact reads.
 * @property {string} [artifactReaderExternalId] Required agreed external ID when assuming the artifact reader.
 * @property {string} [artifactBucket] Permitted artifact bucket; retrieval fails without it.
 * @property {string} [artifactPrefix] Permitted key prefix; defaults to artifacts/.
 */

/**
 * Host-configured customer ports. These compose AWS clients with existing SHAPE
 * verification; they do not grant access, create resources, or substitute a catalog.
 * getApprovedRecord(assetRef) refreshes exact approved metadata through Registry MCP.
 * getArtifact(exactReference) returns verified immutable bytes from the separate reader.
 * Injectable credentialProvider/createStsClient/createS3Client/search adapters are
 * for trusted host installation and tests, never accepted from a tool request.
 *
 * @param {AwsWorkflowConfiguration} config
 * @param {Object} [dependencies]
 */
export function createAwsWorkflowPorts(config, dependencies = {}) {
  const configuration = Object.freeze({ ...config });
  const limits = artifactResourceLimits(configuration.artifactLimits);
  required(configuration.region, "region");
  required(configuration.registryId, "registryId");
  required(configuration.catalogProfile, "catalogProfile");
  if (configuration.artifactProfile && configuration.artifactReaderRoleArn)
    throw new Error(
      "Configure one artifact credential source: profile or reader role.",
    );
  if (configuration.artifactReaderRoleArn)
    required(
      configuration.artifactReaderExternalId,
      "artifact reader external ID",
    );
  const source = sourceProvider(configuration.catalogProfile, dependencies);
  const catalogCredentials = configuration.catalogReaderRoleArn
    ? assumedProvider(
        {
          region: configuration.region,
          roleArn: configuration.catalogReaderRoleArn,
          sessionName: "shape-workflow-catalog-reader",
        },
        source,
        dependencies,
      )
    : source;
  let artifactCredentials;
  let s3;
  const search = dependencies.search ?? searchRegistryMcp;
  return Object.freeze({
    async getApprovedRecord(assetRef) {
      if (
        typeof assetRef !== "string" ||
        !/^[a-z][a-z0-9.-]+@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(assetRef)
      )
        throw new Error("An exact SHAPE asset reference is required.");
      const separator = assetRef.lastIndexOf("@");
      const name = `shape.${assetRef.slice(0, separator)}`;
      const version = assetRef.slice(separator + 1);
      const response = await search({
        region: configuration.region,
        registryId: configuration.registryId,
        credentials: catalogCredentials,
        query: `Find the exact approved asset ${assetRef} and its delivery metadata.`,
      });
      const matches = registryRecordsFoundInMcpResponse(response).filter(
        (record) => record.name === name && record.recordVersion === version,
      );
      if (matches.length !== 1)
        throw new Error(
          "Agent Registry did not return one exact approved asset.",
        );
      const record = matches[0];
      exactArtifactReferenceFromMcpRecord(record);
      return record;
    },
    async getArtifact(reference) {
      assertArtifactScope(reference, configuration);
      if (!artifactCredentials) {
        if (configuration.artifactProfile) {
          artifactCredentials = sourceProvider(
            configuration.artifactProfile,
            dependencies,
          );
        } else if (configuration.artifactReaderRoleArn) {
          artifactCredentials = assumedProvider(
            {
              region: configuration.region,
              roleArn: configuration.artifactReaderRoleArn,
              externalId: configuration.artifactReaderExternalId,
              sessionName: "shape-workflow-artifact-reader",
            },
            catalogCredentials,
            dependencies,
          );
        } else {
          throw new Error(
            "Configure separate artifact reader authority before artifact retrieval.",
          );
        }
      }
      s3 ??= (
        dependencies.createS3Client ?? ((options) => new S3Client(options))
      )({
        region: configuration.region,
        credentials: artifactCredentials,
      });
      return fetchExactS3Artifact(
        reference,
        {
          async getObject({ bucket, key, versionId, abortSignal }) {
            const response = await s3.send(
              new GetObjectCommand({
                Bucket: bucket,
                Key: key,
                VersionId: versionId,
              }),
              { abortSignal },
            );
            if (!response.Body)
              throw new Error(
                "The pinned S3 object returned no artifact bytes.",
              );
            return { body: response.Body, versionId: response.VersionId };
          },
        },
        limits,
      );
    },
  });
}

function assertRecordMatches(actual, expected) {
  for (const key of [
    "name",
    "recordType",
    "recordVersion",
    "description",
    "descriptors",
  ]) {
    if (canonicalizeJson(actual[key]) !== canonicalizeJson(expected[key]))
      throw new Error(
        "The actual Registry record differs from the reviewed exact content.",
      );
  }
}

/**
 * @typedef {Object} AwsPublicationConfiguration
 * @property {string} region Host-bound AWS Region.
 * @property {string} registryId Host-bound Registry ID.
 * @property {string} [publisherProfile] Named publisher source profile; enables publishArtifact/submit.
 * @property {string} [publisherRoleArn] Optional dedicated publisher role.
 * @property {string} [curatorProfile] Named curator source profile; enables review/approve.
 * @property {string} [curatorRoleArn] Optional dedicated curator role, different from publisher role.
 * @property {string} [artifactBucket] Explicit private versioned contribution bucket.
 * @property {string} [artifactPrefix] Owned contribution key prefix; defaults to artifacts/.
 */

/**
 * Partner-only ports delegate publication and approval to Agent Registry. The
 * caller supplies human review/approval handling; these ports never infer it.
 * publishArtifact({prepared,key}) verifies private/versioned storage and immutable bytes.
 * submit({record,recordId?}) returns actual pending/approved Registry state.
 * review({recordId,expectedRecord?}) refreshes and optionally binds exact reviewed content.
 * approve({recordId,reason,expectedRecord?}) delegates to the existing Registry curator.
 * getStatus({recordId}) returns refreshed service state under the configured authority.
 * Separate publisher/curator credentials are lazy and in-memory. No IAM grants,
 * bucket policies, roles, secrets or substitute approval catalog are created.
 *
 * @param {AwsPublicationConfiguration} config
 * @param {Object} [dependencies]
 */
export function createAwsPublicationPorts(config, dependencies = {}) {
  const configuration = Object.freeze({ ...config });
  const limits = artifactResourceLimits(configuration.artifactLimits);
  required(configuration.region, "region");
  required(configuration.registryId, "registryId");
  const publisherConfigured = Boolean(configuration.publisherProfile);
  const curatorConfigured = Boolean(configuration.curatorProfile);
  if (!publisherConfigured && !curatorConfigured)
    throw new Error("Configure explicit publisher or curator authority.");
  if (
    publisherConfigured &&
    curatorConfigured &&
    ((configuration.publisherRoleArn &&
      configuration.publisherRoleArn === configuration.curatorRoleArn) ||
      (!configuration.publisherRoleArn &&
        !configuration.curatorRoleArn &&
        configuration.publisherProfile === configuration.curatorProfile))
  )
    throw new Error("Configure separate publisher and curator authorities.");

  function role(profile, roleArn, sessionName) {
    const source = sourceProvider(profile, dependencies);
    return roleArn
      ? assumedProvider(
          { region: configuration.region, roleArn, sessionName },
          source,
          dependencies,
        )
      : source;
  }
  let publisher;
  let curator;
  let publisherControl;
  let curatorControl;
  let publisherS3;
  let publisherCredentials;
  let curatorCredentials;
  function control(authority) {
    if (authority === "publisher") {
      publisherCredentials ??= role(
        configuration.publisherProfile,
        configuration.publisherRoleArn,
        "shape-workflow-publisher",
      );
      publisherControl ??= (
        dependencies.createControlClient ??
        ((options) => new AgentRegistryControlClient(options))
      )({
        region: configuration.region,
        credentials: publisherCredentials,
      });
      publisher ??= new RegistryPublisher(publisherControl);
      return publisherControl;
    }
    curatorCredentials ??= role(
      configuration.curatorProfile,
      configuration.curatorRoleArn,
      "shape-workflow-curator",
    );
    curatorControl ??= (
      dependencies.createControlClient ??
      ((options) => new AgentRegistryControlClient(options))
    )({
      region: configuration.region,
      credentials: curatorCredentials,
    });
    curator ??= new RegistryCurator(curatorControl);
    return curatorControl;
  }
  async function recordStatus(recordId, authority) {
    const { $metadata: _transport, ...record } = await control(authority).send(
      new GetRegistryRecordCommand({
        registryId: configuration.registryId,
        recordId: required(recordId, "recordId"),
      }),
    );
    if (!record.recordId || !record.status)
      throw new Error("Agent Registry returned an incomplete record status.");
    // Map SDK timestamps and optional values to their JSON wire representation.
    return JSON.parse(JSON.stringify(record));
  }
  const ports = {
    getStatus: ({ recordId }) =>
      recordStatus(recordId, curatorConfigured ? "curator" : "publisher"),
  };
  if (publisherConfigured) {
    ports.publishArtifact = async ({ prepared, key }) => {
      assertArtifactLimit(
        prepared.bytes.length,
        limits.maxArtifactBytes,
        "Serialized bundle bytes",
      );
      assertArtifactLimit(
        prepared.bundle.files.length,
        limits.maxFiles,
        "Bundle file count",
      );
      const reference = {
        bucket: required(configuration.artifactBucket, "artifactBucket"),
        key,
        digest: prepared.digest,
      };
      assertArtifactScope(reference, configuration);
      if (sha256Bytes(prepared.bytes) !== prepared.digest)
        throw new Error(
          "Contribution bytes differ from the reviewed package digest.",
        );
      required(prepared.assetRef, "assetRef");
      control("publisher");
      publisherS3 ??= (
        dependencies.createS3Client ?? ((options) => new S3Client(options))
      )({
        region: configuration.region,
        credentials: publisherCredentials,
      });
      const [versioning, access] = await Promise.all([
        publisherS3.send(
          new GetBucketVersioningCommand({ Bucket: reference.bucket }),
        ),
        publisherS3.send(
          new GetPublicAccessBlockCommand({ Bucket: reference.bucket }),
        ),
      ]);
      if (
        versioning.Status !== "Enabled" ||
        ![
          "BlockPublicAcls",
          "IgnorePublicAcls",
          "BlockPublicPolicy",
          "RestrictPublicBuckets",
        ].every(
          (flag) => access.PublicAccessBlockConfiguration?.[flag] === true,
        )
      )
        throw new Error(
          "Contribution upload requires private, fully blocked, versioned storage.",
        );
      let versionId;
      try {
        const uploaded = await publisherS3.send(
          new PutObjectCommand({
            Bucket: reference.bucket,
            Key: reference.key,
            Body: prepared.bytes,
            ContentType: "application/vnd.project-shape.artifact-bundle+json",
            IfNoneMatch: "*",
            ChecksumAlgorithm: "SHA256",
            Metadata: {
              "shape-artifact-sha256": prepared.digest.slice(7),
              "shape-asset-ref": prepared.assetRef,
            },
          }),
        );
        versionId = uploaded.VersionId;
      } catch (error) {
        if (
          error.name !== "PreconditionFailed" &&
          error.$metadata?.httpStatusCode !== 412
        )
          throw error;
        // Probe only identity metadata. GetObject here would leave an unread
        // response stream holding a socket before the verified pinned download.
        const existing = await publisherS3.send(
          new HeadObjectCommand({
            Bucket: reference.bucket,
            Key: reference.key,
          }),
        );
        if (
          !existing.VersionId ||
          existing.Metadata?.["shape-artifact-sha256"] !==
            prepared.digest.slice(7) ||
          existing.Metadata?.["shape-asset-ref"] !== prepared.assetRef
        )
          throw new Error(
            "The owned artifact key is occupied by different content. Nothing was overwritten.",
          );
        versionId = existing.VersionId;
      }
      if (!versionId)
        throw new Error(
          "The versioned artifact upload omitted its immutable version.",
        );
      return fetchExactS3Artifact(
        { ...reference, versionId },
        {
          async getObject(input) {
            const stored = await publisherS3.send(
              new GetObjectCommand({
                Bucket: input.bucket,
                Key: input.key,
                VersionId: input.versionId,
              }),
              { abortSignal: input.abortSignal },
            );
            if (!stored.Body)
              throw new Error(
                "The published immutable artifact returned no bytes.",
              );
            return { body: stored.Body, versionId: stored.VersionId };
          },
        },
        limits,
      ).then(({ bytes: _bytes, ...exact }) => exact);
    };
    ports.submit = async ({ record, recordId }) => {
      control("publisher");
      if (!recordId) {
        const created = await publisher.create(
          configuration.registryId,
          record,
        );
        recordId = created.recordId;
      }
      let actual = await recordStatus(recordId, "publisher");
      if (actual.status === "CREATING") {
        await publisher.waitForStatus(configuration.registryId, recordId, [
          "DRAFT",
        ]);
        actual = await recordStatus(recordId, "publisher");
      }
      assertRecordMatches(actual, record);
      if (actual.status === "DRAFT") {
        await publisher.submit(configuration.registryId, recordId);
        await publisher.waitForStatus(configuration.registryId, recordId, [
          "PENDING_APPROVAL",
        ]);
      } else if (!["PENDING_APPROVAL", "APPROVED"].includes(actual.status)) {
        throw new Error(
          "The actual Registry record cannot be submitted from this state.",
        );
      }
      return recordStatus(recordId, "publisher");
    };
  }
  if (curatorConfigured) {
    ports.review = async ({ recordId, expectedRecord }) => {
      const actual = await recordStatus(recordId, "curator");
      if (!["PENDING_APPROVAL", "APPROVED"].includes(actual.status))
        throw new Error(
          "The actual Registry record is not ready for curator review.",
        );
      if (expectedRecord) assertRecordMatches(actual, expectedRecord);
      return actual;
    };
    ports.approve = async ({ recordId, reason, expectedRecord }) => {
      control("curator");
      if (expectedRecord) {
        const actual = await recordStatus(recordId, "curator");
        assertRecordMatches(actual, expectedRecord);
      }
      await curator.approve(
        configuration.registryId,
        required(recordId, "recordId"),
        required(reason, "review reason"),
      );
      await curator.waitForStatus(configuration.registryId, recordId, [
        "APPROVED",
      ]);
      return recordStatus(recordId, "curator");
    };
  }
  return Object.freeze(ports);
}
