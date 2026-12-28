import { describe, expect, it, vi } from "vitest";
import {
  canonicalizeJson,
  formatRegistryDescription,
  sha256Bytes,
} from "../../packages/core/dist/index.js";
import {
  createAwsPublicationPorts,
  createAwsWorkflowPorts,
} from "../../integrations/aws/workflow-ports.mjs";
import {
  lookupRegistryMcp,
  registryRecordsFoundInMcpResponse,
  searchRegistryMcp,
} from "../../integrations/aws/registry-mcp.mjs";

const region = "us-west-2";
const reference = {
  bucket: "synthetic-partner-artifacts",
  key: "artifacts/document/policy.json",
  versionId: "immutable-v1",
  digest: sha256Bytes("approved policy"),
};
const config = {
  region,
  registryId: "synthetic-registry",
  catalogProfile: "customer-source",
  catalogReaderRoleArn: "arn:aws:iam::123456789012:role/CatalogReader",
  artifactReaderRoleArn: "arn:aws:iam::210987654321:role/ArtifactReader",
  artifactReaderExternalId: "synthetic-agreed-external-id",
  artifactBucket: reference.bucket,
};

function record(overrides = {}) {
  return {
    recordId: "synthetic-record",
    name: "shape.policy-pack.document",
    recordType: "CUSTOM",
    recordVersion: "1.0.0",
    status: "APPROVED",
    descriptors: { custom: { data: '{"version":"1.0.0"}' } },
    description: formatRegistryDescription({
      description: "Synthetic reusable document policy.",
      applicability: { prerequisites: [] },
      proof: { knownLimitations: ["Requires customer validation."] },
      source: {
        uri: `s3://${reference.bucket}/${reference.key}?versionId=${reference.versionId}`,
        immutableRef: `versionId:${reference.versionId}`,
        digest: reference.digest,
      },
    }),
    ...overrides,
  };
}

function fixture(overrides = {}) {
  const requests = [];
  const source = {
    accessKeyId: "synthetic-source",
    secretAccessKey: "synthetic-source-only",
    sessionToken: "synthetic-source-token",
  };
  const credentialProvider = vi.fn(() => async () => source);
  const createStsClient = vi.fn(({ credentials }) => ({
    send: async (command) => {
      const from = await credentials();
      requests.push({ kind: "assume-role", input: command.input, from });
      const name = command.input.RoleArn.endsWith("/CatalogReader")
        ? "catalog"
        : "artifact";
      return {
        Credentials: {
          AccessKeyId: `synthetic-${name}`,
          SecretAccessKey: `synthetic-${name}-only`,
          SessionToken: `synthetic-${name}-token`,
          Expiration: new Date(Date.now() + 3600000),
        },
      };
    },
  }));
  const lookup = vi.fn(async ({ credentials, name, version }) => {
    requests.push({
      kind: "registry-read",
      from: await credentials(),
      name,
      version,
    });
    return {
      result: { content: [{ type: "text", text: JSON.stringify([record()]) }] },
    };
  });
  const createS3Client = vi.fn(({ credentials }) => ({
    send: async (command) => {
      requests.push({
        kind: "artifact-read",
        from: await credentials(),
        input: command.input,
      });
      return {
        VersionId: reference.versionId,
        Body: new TextEncoder().encode("approved policy"),
      };
    },
  }));
  const dependencies = {
    credentialProvider,
    createStsClient,
    createS3Client,
    lookup,
    ...overrides,
  };
  return {
    ports: createAwsWorkflowPorts(config, dependencies),
    requests,
    dependencies,
  };
}

describe("AWS workflow ports use the actual services, not recording state", () => {
  it("uses a scoped customer catalog role and a separate artifact role", async () => {
    const { ports, requests, dependencies } = fixture();
    await expect(
      ports.getApprovedRecord("policy-pack.document@1.0.0"),
    ).resolves.toMatchObject({
      name: "shape.policy-pack.document",
      status: "APPROVED",
    });
    const artifact = await ports.getArtifact(reference);
    expect(artifact.bytes).toEqual(new TextEncoder().encode("approved policy"));
    const registry = requests.find(
      (request) => request.kind === "registry-read",
    );
    const download = requests.find(
      (request) => request.kind === "artifact-read",
    );
    expect(registry.from.accessKeyId).toBe("synthetic-catalog");
    expect(download.from.accessKeyId).toBe("synthetic-artifact");
    expect(download.input).toEqual({
      Bucket: reference.bucket,
      Key: reference.key,
      VersionId: reference.versionId,
    });
    const assumption = requests.find(
      (request) => request.input?.RoleArn === config.artifactReaderRoleArn,
    );
    expect(assumption.input.ExternalId).toBe(config.artifactReaderExternalId);
    expect(assumption.from.accessKeyId).toBe("synthetic-catalog");
    expect(dependencies.credentialProvider).toHaveBeenCalledWith({
      profile: config.catalogProfile,
    });
    expect(dependencies.credentialProvider).not.toHaveBeenCalledWith({
      profile: "default",
    });
    expect(ports).not.toHaveProperty("submit");
    expect(ports).not.toHaveProperty("approve");
  });

  it("does not use returned near-match, pending or duplicate records", async () => {
    for (const entries of [
      [record({ recordVersion: "1.1.0" })],
      [record({ status: "PENDING_APPROVAL" })],
      [record(), record({ recordId: "different-record" })],
    ]) {
      const { ports } = fixture({
        lookup: vi.fn(async () => ({ result: entries })),
      });
      await expect(
        ports.getApprovedRecord("policy-pack.document@1.0.0"),
      ).rejects.toThrow();
    }
  });

  it("refreshes exact Registry metadata on every request and stops when unavailable", async () => {
    const lookup = vi
      .fn()
      .mockResolvedValueOnce({ result: [record()] })
      .mockRejectedValueOnce(new Error("Registry unavailable"));
    const { ports } = fixture({ lookup });
    await ports.getApprovedRecord("policy-pack.document@1.0.0");
    await expect(
      ports.getApprovedRecord("policy-pack.document@1.0.0"),
    ).rejects.toThrow("Registry unavailable");
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(lookup.mock.calls[0][0]).toMatchObject({
      name: "shape.policy-pack.document",
      version: "1.0.0",
    });
  });

  it("rejects immutable-version and digest mismatches using the core validator", async () => {
    for (const response of [
      { VersionId: "different-version", Body: "approved policy" },
      { VersionId: reference.versionId, Body: "tampered policy" },
    ]) {
      const { ports } = fixture({
        createS3Client: vi.fn(() => ({ send: vi.fn(async () => response) })),
      });
      await expect(ports.getArtifact(reference)).rejects.toThrow();
    }
  });

  it("rejects unconfigured artifact access or out-of-scope source before an AWS read", async () => {
    const createS3Client = vi.fn();
    const ports = createAwsWorkflowPorts(
      {
        region,
        registryId: config.registryId,
        catalogProfile: config.catalogProfile,
      },
      { createS3Client },
    );
    await expect(ports.getArtifact(reference)).rejects.toThrow("artifact");
    const prepared = fixture({ createS3Client });
    for (const input of [
      { ...reference, bucket: "unapproved-bucket" },
      { ...reference, key: "customer-private/data.json" },
      { ...reference, key: "artifacts/../customer-private/data.json" },
    ]) {
      await expect(prepared.ports.getArtifact(input)).rejects.toThrow();
    }
    expect(createS3Client).not.toHaveBeenCalled();
  });

  it("requires an explicit source profile and does not silently use partner/default credentials", () => {
    expect(() =>
      createAwsWorkflowPorts({ region, registryId: "synthetic-registry" }),
    ).toThrow("catalogProfile");
    expect(() =>
      createAwsWorkflowPorts({
        ...config,
        artifactReaderExternalId: undefined,
      }),
    ).toThrow("external");
    expect(() =>
      createAwsWorkflowPorts({ ...config, artifactProfile: "another-reader" }),
    ).toThrow("one");
  });

  it("supports an explicitly configured artifact-only profile without borrowing catalog credentials", async () => {
    const credentialProvider = vi.fn(({ profile }) => async () => ({
      accessKeyId: `synthetic-${profile}`,
      secretAccessKey: "synthetic-profile-only",
      sessionToken: "synthetic-profile-token",
    }));
    const observed = [];
    const ports = createAwsWorkflowPorts(
      {
        region,
        registryId: config.registryId,
        catalogProfile: "customer-source",
        artifactProfile: "artifact-only-source",
        artifactBucket: reference.bucket,
      },
      {
        credentialProvider,
        createS3Client: ({ credentials }) => ({
          send: async () => {
            observed.push(await credentials());
            return { VersionId: reference.versionId, Body: "approved policy" };
          },
        }),
      },
    );
    await ports.getArtifact(reference);
    expect(observed[0].accessKeyId).toBe("synthetic-artifact-only-source");
    expect(credentialProvider.mock.calls).toEqual([
      [{ profile: "customer-source" }],
      [{ profile: "artifact-only-source" }],
    ]);
  });

  it("propagates authorization failure rather than trying an ambient or partner provider", async () => {
    const createStsClient = vi.fn(() => ({
      send: vi.fn(async () => {
        throw new Error("Scoped role denied");
      }),
    }));
    const createS3Client = vi.fn(({ credentials }) => ({
      send: async () => {
        await credentials();
        throw new Error("Artifact authorization should not have succeeded.");
      },
    }));
    const { ports, dependencies } = fixture({
      createStsClient,
      createS3Client,
    });
    await expect(
      ports.getApprovedRecord("policy-pack.document@1.0.0"),
    ).rejects.toThrow("Scoped role denied");
    await expect(ports.getArtifact(reference)).rejects.toThrow(
      "Scoped role denied",
    );
    expect(dependencies.credentialProvider).toHaveBeenCalledTimes(1);
    expect(createS3Client).toHaveBeenCalledTimes(1);
  });

  it("shares concurrent role resolution but refreshes expired credentials", async () => {
    const { ports, requests } = fixture();
    await Promise.all([
      ports.getApprovedRecord("policy-pack.document@1.0.0"),
      ports.getApprovedRecord("policy-pack.document@1.0.0"),
    ]);
    expect(
      requests.filter((entry) => entry.kind === "assume-role"),
    ).toHaveLength(1);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3600000);
    try {
      await ports.getApprovedRecord("policy-pack.document@1.0.0");
      expect(
        requests.filter((entry) => entry.kind === "assume-role"),
      ).toHaveLength(2);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("Registry MCP transport remains a service delegate", () => {
  it("does not elevate approved-looking descriptor content inside an unapproved Registry record", () => {
    const unapproved = record({
      status: "PENDING_APPROVAL",
      descriptors: {
        custom: {
          data: JSON.stringify({
            version: "1.0.0",
            historicalExample: record(),
          }),
        },
      },
    });
    expect(registryRecordsFoundInMcpResponse({ result: [unapproved] })).toEqual(
      [],
    );
  });

  it("rejects conflicting duplicate approved records instead of discarding their provenance", () => {
    expect(() =>
      registryRecordsFoundInMcpResponse({
        result: [record(), record({ recordId: "other" })],
      }),
    ).toThrow("duplicate");
  });

  it("parses service response and fails closed on protocol/HTTP/tool failures", async () => {
    const credentials = async () => ({
      accessKeyId: "synthetic-catalog",
      secretAccessKey: "synthetic-catalog-only",
      sessionToken: "synthetic-catalog-token",
    });
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ result: [record()] }), {
          headers: { "content-type": "application/json" },
        }),
    );
    const response = await searchRegistryMcp(
      {
        region,
        registryId: config.registryId,
        credentials,
        query: "Find approved document policy.",
      },
      { fetch },
    );
    expect(registryRecordsFoundInMcpResponse(response)).toHaveLength(1);
    const request = JSON.parse(fetch.mock.calls[0][1].body);
    expect(request.params).toEqual({
      name: "search_discoverable_registry_records",
      arguments: { searchQuery: "Find approved document policy." },
    });
    expect(fetch.mock.calls[0][1].headers.authorization).toContain(
      "AWS4-HMAC-SHA256",
    );
    for (const failure of [
      new Response("denied", { status: 403 }),
      new Response(JSON.stringify({ error: { code: -32603 } })),
      new Response(JSON.stringify({ result: { isError: true, content: [] } })),
      new Response("", { headers: { "content-type": "text/event-stream" } }),
    ]) {
      await expect(
        searchRegistryMcp(
          {
            region,
            registryId: config.registryId,
            credentials,
            query: "Find approved document policy.",
          },
          { fetch: vi.fn(async () => failure) },
        ),
      ).rejects.toThrow();
    }
  });

  it("does not truncate queries or call AWS when input is malformed", async () => {
    const fetch = vi.fn();
    for (const query of ["", "x".repeat(257)]) {
      await expect(
        searchRegistryMcp(
          {
            region,
            registryId: config.registryId,
            query,
          },
          { fetch },
        ),
      ).rejects.toThrow("256");
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reads the exact approved version across Registry pages before fetching its full descriptor", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: {
              structuredContent: {
                registryRecords: [
                  record({ recordVersion: "0.9.0" }),
                  record({ status: "PENDING_APPROVAL" }),
                ],
                nextToken: "next-page",
              },
            },
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ registryRecords: [record()] }),
                },
              ],
            },
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ result: { registryRecords: [record()] } }),
        ),
      );
    const response = await lookupRegistryMcp(
      {
        region,
        registryId: config.registryId,
        name: "shape.policy-pack.document",
        version: "1.0.0",
      },
      { fetch, signer: { sign: async (request) => request } },
    );
    expect(registryRecordsFoundInMcpResponse(response)).toEqual([record()]);
    expect(
      fetch.mock.calls.map(([, request]) => JSON.parse(request.body).params),
    ).toEqual([
      {
        name: "list_discoverable_registry_records",
        arguments: { maxResults: 100 },
      },
      {
        name: "list_discoverable_registry_records",
        arguments: { maxResults: 100, nextToken: "next-page" },
      },
      {
        name: "batch_get_discoverable_registry_record",
        arguments: { recordIds: ["synthetic-record"] },
      },
    ]);
  });
});

describe("partner publication ports retain actual Registry authority and status", () => {
  const publicationConfig = {
    region,
    registryId: config.registryId,
    publisherProfile: "partner-source",
    publisherRoleArn: "arn:aws:iam::210987654321:role/Publisher",
    curatorProfile: "partner-source",
    curatorRoleArn: "arn:aws:iam::210987654321:role/Curator",
    artifactBucket: reference.bucket,
  };
  const serialized = {
    name: "shape.policy-pack.document",
    displayName: "Document policy",
    description: record().description,
    recordType: "CUSTOM",
    recordVersion: "1.0.0",
    descriptors: record().descriptors,
    tags: { "shape:owner-primary": "partner-curator" },
  };

  function partnerFixture(extra = {}) {
    const requests = [];
    let status = "DRAFT";
    const credentialProvider = () => async () => ({
      accessKeyId: "synthetic-partner-source",
      secretAccessKey: "synthetic-partner-source-only",
      sessionToken: "synthetic-partner-source-token",
    });
    const createStsClient = () => ({
      send: async (command) => ({
        Credentials: {
          AccessKeyId: command.input.RoleArn.endsWith("/Publisher")
            ? "synthetic-publisher"
            : "synthetic-curator",
          SecretAccessKey: "synthetic-role-only",
          SessionToken: "synthetic-role-token",
          Expiration: new Date(Date.now() + 3600000),
        },
      }),
    });
    const createControlClient = ({ credentials }) => ({
      send: async (command) => {
        requests.push({
          operation: command.constructor.name,
          from: await credentials(),
          input: command.input,
        });
        if (command.constructor.name === "CreateRegistryRecordCommand")
          return {
            recordArn:
              "arn:aws:agent-registry:us-west-2:210987654321:registry/synthetic-registry/record/synthetic-record",
            status,
          };
        if (
          command.constructor.name === "SubmitRegistryRecordForApprovalCommand"
        )
          status = "PENDING_APPROVAL";
        if (command.constructor.name === "UpdateRegistryRecordStatusCommand")
          status = command.input.status;
        return {
          ...serialized,
          recordId: "synthetic-record",
          status,
          updatedAt: new Date(),
          $metadata: { httpStatusCode: 200, cfId: undefined },
        };
      },
    });
    return {
      requests,
      ports: createAwsPublicationPorts(publicationConfig, {
        credentialProvider,
        createStsClient,
        createControlClient,
        ...extra,
      }),
    };
  }

  it("submits via publisher and approves only via the separate curator", async () => {
    const { ports, requests } = partnerFixture();
    const submitted = await ports.submit({ record: serialized });
    expect(submitted.status).toBe("PENDING_APPROVAL");
    const reviewed = await ports.review({
      recordId: submitted.recordId,
      expectedRecord: serialized,
    });
    expect(reviewed.status).toBe("PENDING_APPROVAL");
    const approved = await ports.approve({
      recordId: submitted.recordId,
      reason: "Reviewed permitted source, decisions and exact immutable bytes.",
    });
    expect(approved.status).toBe("APPROVED");
    for (const record of [submitted, reviewed, approved]) {
      expect(record).not.toHaveProperty("$metadata");
      expect(JSON.parse(canonicalizeJson(record)).updatedAt).toBe(
        record.updatedAt,
      );
      expect(typeof record.updatedAt).toBe("string");
    }
    expect(
      (await ports.getStatus({ recordId: submitted.recordId })).status,
    ).toBe("APPROVED");
    expect(
      requests.find(
        (entry) => entry.operation === "SubmitRegistryRecordForApprovalCommand",
      ).from.accessKeyId,
    ).toBe("synthetic-publisher");
    expect(
      requests.find(
        (entry) => entry.operation === "UpdateRegistryRecordStatusCommand",
      ).from.accessKeyId,
    ).toBe("synthetic-curator");
  });

  it("does not expose curator operations to a publisher-only installation", () => {
    const ports = createAwsPublicationPorts({
      region,
      registryId: config.registryId,
      publisherProfile: "partner-source",
    });
    expect(ports).toHaveProperty("submit");
    expect(ports).not.toHaveProperty("approve");
    expect(ports).not.toHaveProperty("review");
    expect(() =>
      createAwsPublicationPorts({
        ...publicationConfig,
        curatorRoleArn: publicationConfig.publisherRoleArn,
      }),
    ).toThrow("separate");
    expect(() =>
      createAwsPublicationPorts({
        ...publicationConfig,
        curatorProfile: "different-source",
        curatorRoleArn: publicationConfig.publisherRoleArn,
      }),
    ).toThrow("separate");
    const curatorOnly = createAwsPublicationPorts({
      region,
      registryId: config.registryId,
      curatorProfile: "partner-curator",
    });
    expect(curatorOnly).toHaveProperty("review");
    expect(curatorOnly).not.toHaveProperty("submit");
    expect(curatorOnly).not.toHaveProperty("publishArtifact");
  });

  it("refuses to submit an existing record whose exact content has changed", async () => {
    const { ports, requests } = partnerFixture();
    await expect(
      ports.submit({
        record: {
          ...serialized,
          descriptors: { custom: { data: '{"version":"1.1.0"}' } },
        },
        recordId: "synthetic-record",
      }),
    ).rejects.toThrow("differs");
    expect(
      requests.some(
        (entry) => entry.operation === "SubmitRegistryRecordForApprovalCommand",
      ),
    ).toBe(false);
  });

  it("checks storage privacy/versioning before uploading and verifies the pinned bytes", async () => {
    const calls = [];
    const createS3Client = ({ credentials }) => ({
      send: async (command) => {
        calls.push({
          name: command.constructor.name,
          from: await credentials(),
          input: command.input,
        });
        switch (command.constructor.name) {
          case "GetBucketVersioningCommand":
            return { Status: "Enabled" };
          case "GetPublicAccessBlockCommand":
            return {
              PublicAccessBlockConfiguration: {
                BlockPublicAcls: true,
                IgnorePublicAcls: true,
                BlockPublicPolicy: true,
                RestrictPublicBuckets: true,
              },
            };
          case "PutObjectCommand":
            return { VersionId: reference.versionId };
          case "GetObjectCommand":
            return { VersionId: reference.versionId, Body: "approved policy" };
          default:
            throw new Error("unexpected operation");
        }
      },
    });
    const { ports } = partnerFixture({ createS3Client });
    const prepared = {
      assetRef: "policy-pack.document@1.0.0",
      bundle: { files: [{ path: "policy.json" }] },
      bytes: new TextEncoder().encode("approved policy"),
      digest: reference.digest,
    };
    await expect(
      ports.publishArtifact({ prepared, key: reference.key }),
    ).resolves.toEqual(reference);
    const upload = calls.find((entry) => entry.name === "PutObjectCommand");
    expect(upload.from.accessKeyId).toBe("synthetic-publisher");
    expect(upload.input.IfNoneMatch).toBe("*");
    expect(
      calls.findIndex((entry) => entry.name === "GetPublicAccessBlockCommand"),
    ).toBeLessThan(
      calls.findIndex((entry) => entry.name === "PutObjectCommand"),
    );
    const denied = partnerFixture({
      createS3Client: () => ({
        send: async (command) => {
          if (command.constructor.name === "GetBucketVersioningCommand")
            return { Status: "Suspended" };
          if (command.constructor.name === "GetPublicAccessBlockCommand")
            return { PublicAccessBlockConfiguration: {} };
          throw new Error("upload should not run");
        },
      }),
    });
    await expect(
      denied.ports.publishArtifact({ prepared, key: reference.key }),
    ).rejects.toThrow("private");
  });

  it("never overwrites an occupied artifact key and verifies existing bytes rather than trusting metadata", async () => {
    const prepared = {
      assetRef: "policy-pack.document@1.0.0",
      bundle: { files: [{ path: "policy.json" }] },
      bytes: new TextEncoder().encode("approved policy"),
      digest: reference.digest,
    };
    for (const bytes of ["approved policy", "corrupted content"]) {
      const calls = [];
      const { ports } = partnerFixture({
        createS3Client: () => ({
          send: async (command) => {
            calls.push(command);
            switch (command.constructor.name) {
              case "GetBucketVersioningCommand":
                return { Status: "Enabled" };
              case "GetPublicAccessBlockCommand":
                return {
                  PublicAccessBlockConfiguration: {
                    BlockPublicAcls: true,
                    IgnorePublicAcls: true,
                    BlockPublicPolicy: true,
                    RestrictPublicBuckets: true,
                  },
                };
              case "PutObjectCommand":
                throw Object.assign(new Error("occupied"), {
                  name: "PreconditionFailed",
                });
              case "HeadObjectCommand":
                return {
                  VersionId: reference.versionId,
                  Metadata: {
                    "shape-artifact-sha256": reference.digest.slice(7),
                    "shape-asset-ref": prepared.assetRef,
                  },
                };
              case "GetObjectCommand":
                if (command.input.VersionId !== reference.versionId)
                  throw new Error(
                    "Only a pinned artifact body may be downloaded.",
                  );
                return { VersionId: reference.versionId, Body: bytes };
              default:
                throw new Error("unexpected operation");
            }
          },
        }),
      });
      if (bytes === "approved policy")
        await expect(
          ports.publishArtifact({ prepared, key: reference.key }),
        ).resolves.toEqual(reference);
      else
        await expect(
          ports.publishArtifact({ prepared, key: reference.key }),
        ).rejects.toThrow("digest");
      expect(
        calls.filter(
          (command) => command.constructor.name === "PutObjectCommand",
        ),
      ).toHaveLength(1);
      expect(
        calls.find((command) => command.constructor.name === "PutObjectCommand")
          .input.IfNoneMatch,
      ).toBe("*");
      expect(
        calls
          .filter((command) => command.constructor.name === "GetObjectCommand")
          .at(-1).input.VersionId,
      ).toBe(reference.versionId);
      expect(
        calls.filter(
          (command) => command.constructor.name === "HeadObjectCommand",
        ),
      ).toHaveLength(1);
      expect(
        calls.filter(
          (command) => command.constructor.name === "GetObjectCommand",
        ),
      ).toHaveLength(1);
    }
  });

  it("rejects occupied-key metadata, missing immutable version and a mismatched pinned download", async () => {
    const prepared = {
      assetRef: "policy-pack.document@1.0.0",
      bundle: { files: [{ path: "policy.json" }] },
      bytes: new TextEncoder().encode("approved policy"),
      digest: reference.digest,
    };
    const approvedMetadata = {
      "shape-artifact-sha256": reference.digest.slice(7),
      "shape-asset-ref": prepared.assetRef,
    };
    for (const scenario of [
      {
        metadata: { ...approvedMetadata, "shape-artifact-sha256": "changed" },
        expected: "occupied",
        reads: 0,
      },
      {
        metadata: {
          ...approvedMetadata,
          "shape-asset-ref": "policy-pack.other@1.0.0",
        },
        expected: "occupied",
        reads: 0,
      },
      { versionId: undefined, expected: "occupied", reads: 0 },
      {
        returnedVersionId: "different-immutable-version",
        expected: "different S3 object version",
        reads: 1,
      },
    ]) {
      const calls = [];
      const { ports } = partnerFixture({
        createS3Client: () => ({
          send: async (command) => {
            calls.push(command);
            switch (command.constructor.name) {
              case "GetBucketVersioningCommand":
                return { Status: "Enabled" };
              case "GetPublicAccessBlockCommand":
                return {
                  PublicAccessBlockConfiguration: {
                    BlockPublicAcls: true,
                    IgnorePublicAcls: true,
                    BlockPublicPolicy: true,
                    RestrictPublicBuckets: true,
                  },
                };
              case "PutObjectCommand":
                throw Object.assign(new Error("occupied"), {
                  name: "PreconditionFailed",
                });
              case "HeadObjectCommand":
                return {
                  VersionId: Object.hasOwn(scenario, "versionId")
                    ? scenario.versionId
                    : reference.versionId,
                  Metadata: scenario.metadata ?? approvedMetadata,
                };
              case "GetObjectCommand":
                return {
                  VersionId: scenario.returnedVersionId ?? reference.versionId,
                  Body: "approved policy",
                };
              default:
                throw new Error("unexpected operation");
            }
          },
        }),
      });
      await expect(
        ports.publishArtifact({ prepared, key: reference.key }),
      ).rejects.toThrow(scenario.expected);
      expect(
        calls.filter(
          (command) => command.constructor.name === "GetObjectCommand",
        ),
      ).toHaveLength(scenario.reads);
      expect(
        calls.filter(
          (command) => command.constructor.name === "PutObjectCommand",
        ),
      ).toHaveLength(1);
    }
  });

  it("does not approve content that differs from the reviewed Registry record", async () => {
    const { ports, requests } = partnerFixture();
    await ports.submit({ record: serialized });
    await expect(
      ports.approve({
        recordId: "synthetic-record",
        reason: "Reviewed exact contribution.",
        expectedRecord: { ...serialized, recordVersion: "2.0.0" },
      }),
    ).rejects.toThrow("differs");
    expect(
      requests.some(
        (entry) => entry.operation === "UpdateRegistryRecordStatusCommand",
      ),
    ).toBe(false);
  });
});
