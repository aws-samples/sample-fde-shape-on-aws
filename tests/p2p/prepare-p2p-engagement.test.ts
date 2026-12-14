import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  formatRegistryDescription,
  preparePortfolio,
} from "../../packages/core/dist/index.js";
import * as engagementModule from "../../scripts/prepare-p2p-engagement.mjs";

const {
  agentRegistryClient,
  agentRegistryControlClient,
  s3Client,
  send,
  stsClient,
} = vi.hoisted(() => ({
  agentRegistryClient: vi.fn(),
  agentRegistryControlClient: vi.fn(),
  s3Client: vi.fn(),
  send: vi.fn(),
  stsClient: vi.fn(),
}));

vi.mock("@aws-sdk/client-agent-registry", async () => {
  const actual = await vi.importActual<
    typeof import("@aws-sdk/client-agent-registry")
  >("@aws-sdk/client-agent-registry");
  return {
    ...actual,
    AgentRegistryClient: class {
      public constructor(config: unknown) {
        agentRegistryClient(config);
      }
    },
  };
});

vi.mock("@aws-sdk/client-agent-registry-control", async () => {
  const actual = await vi.importActual<
    typeof import("@aws-sdk/client-agent-registry-control")
  >("@aws-sdk/client-agent-registry-control");
  return {
    ...actual,
    AgentRegistryControlClient: class {
      public constructor(config: unknown) {
        agentRegistryControlClient(config);
      }
    },
  };
});

vi.mock("@aws-sdk/client-s3", async () => {
  const actual =
    await vi.importActual<typeof import("@aws-sdk/client-s3")>(
      "@aws-sdk/client-s3",
    );
  return {
    ...actual,
    S3Client: class {
      public constructor(config: unknown) {
        s3Client(config);
      }
    },
  };
});

vi.mock("@aws-sdk/client-sts", async () => {
  const actual = await vi.importActual<typeof import("@aws-sdk/client-sts")>(
    "@aws-sdk/client-sts",
  );
  return {
    ...actual,
    STSClient: class {
      public constructor(config: unknown) {
        stsClient(config);
      }

      public send(command: unknown) {
        return send(command);
      }
    },
  };
});

const {
  assumeArtifactReaderRole,
  assumeConsumerRole,
  applySelectionOverrides,
  assertPreparationEvidenceInputs,
  assertMcpArtifactBoundary,
  catalogNamesFoundInMcpResponse,
  catalogRecordsFoundInMcpResponse,
  createScopedAwsClients,
  DEFAULT_DISCOVERY_QUERY,
  exactArtifactReferenceFromMcpRecord,
  prepareP2PEngagement,
  registryRecordsFoundInMcpResponse,
  retainJson,
  resolveEngagementAccessInput,
} = engagementModule as unknown as {
  assumeArtifactReaderRole(
    region: string,
    roleArn: string,
    externalId: string,
    sourceCredentials?: object,
  ): Promise<unknown>;
  assumeConsumerRole(region: string, roleArn: string): Promise<unknown>;
  applySelectionOverrides: typeof engagementModule.applySelectionOverrides;
  assertPreparationEvidenceInputs(evidenceRoot: string): Promise<void>;
  assertMcpArtifactBoundary: typeof engagementModule.assertMcpArtifactBoundary;
  catalogNamesFoundInMcpResponse: typeof engagementModule.catalogNamesFoundInMcpResponse;
  catalogRecordsFoundInMcpResponse: typeof engagementModule.catalogRecordsFoundInMcpResponse;
  createScopedAwsClients(
    region: string,
    registryCredentials: object | undefined,
    artifactCredentials: object,
  ): unknown;
  DEFAULT_DISCOVERY_QUERY: string;
  exactArtifactReferenceFromMcpRecord: typeof engagementModule.exactArtifactReferenceFromMcpRecord;
  prepareP2PEngagement(options: Record<string, unknown>): Promise<unknown>;
  registryRecordsFoundInMcpResponse: typeof engagementModule.registryRecordsFoundInMcpResponse;
  retainJson(path: string, value: unknown): Promise<void>;
  resolveEngagementAccessInput(options: {
    registryId?: string;
    artifactBucket?: string;
    artifactReaderRoleArn?: string;
  }): unknown;
};

describe("M6 P2P engagement preparation", () => {
  beforeEach(() => {
    agentRegistryClient.mockClear();
    agentRegistryControlClient.mockClear();
    s3Client.mockClear();
    stsClient.mockClear();
    send.mockReset();
    send.mockResolvedValue({
      Credentials: {
        AccessKeyId: "test-access-key",
        SecretAccessKey: "test-secret-key",
        SessionToken: "test-session-token",
        Expiration: new Date("2030-01-01T00:00:00.000Z"),
      },
    });
  });

  it("keeps the reference discovery query within the Registry MCP limit", async () => {
    expect(DEFAULT_DISCOVERY_QUERY.length).toBeGreaterThan(0);
    expect(DEFAULT_DISCOVERY_QUERY.length).toBeLessThanOrEqual(256);
  });

  it("accepts only the three retained builder inputs before planning", async () => {
    const root = await mkdtemp(join(tmpdir(), "shape-preparation-evidence-"));
    try {
      await Promise.all(
        [
          "builder-access-proof.json",
          "builder-discovery.json",
          "builder-selection-approval.json",
        ].map((name) => writeFile(join(root, name), "{}\n")),
      );
      await expect(
        assertPreparationEvidenceInputs(root),
      ).resolves.toBeUndefined();

      await writeFile(join(root, "unrelated.json"), "{}\n");
      await expect(assertPreparationEvidenceInputs(root)).rejects.toThrow(
        "unexpected files: unrelated.json",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("retains matching builder evidence and rejects changed content", async () => {
    const root = await mkdtemp(join(tmpdir(), "shape-retained-evidence-"));
    const path = join(root, "builder-discovery.json");
    try {
      await retainJson(path, { schemaVersion: "shape.builder-discovery.v1" });
      await expect(
        retainJson(path, { schemaVersion: "shape.builder-discovery.v1" }),
      ).resolves.toBeUndefined();
      await expect(
        retainJson(path, { schemaVersion: "shape.builder-discovery.v2" }),
      ).rejects.toThrow("does not match the approved input");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps only exact selected asset names and versions from MCP output", async () => {
    const prepared = await preparePortfolio("assets/p2p/portfolio.json");
    const response = {
      jsonrpc: "2.0",
      id: "test",
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify([
              {
                name: "shape.skill.invoice-exception-triage",
                recordVersion: "1.0.0",
              },
              {
                name: "shape.mcp.sap-odata-p2p",
                recordVersion: "0.9.0",
              },
            ]),
          },
        ],
      },
    };

    expect(catalogNamesFoundInMcpResponse(response, prepared)).toEqual([
      "shape.mcp.sap-odata-p2p",
      "shape.skill.invoice-exception-triage",
    ]);
    expect(catalogRecordsFoundInMcpResponse(response)).toEqual([
      {
        name: "shape.mcp.sap-odata-p2p",
        recordVersion: "0.9.0",
      },
      {
        name: "shape.skill.invoice-exception-triage",
        recordVersion: "1.0.0",
      },
    ]);
  });

  it("fails closed on empty MCP results and verifies locator digests", () => {
    expect(
      registryRecordsFoundInMcpResponse({
        jsonrpc: "2.0",
        result: { content: [] },
      }),
    ).toEqual([]);

    const digest =
      "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
    const description = formatRegistryDescription({
      description: "Invoice triage skill.",
      applicability: {
        useCaseFamilies: [],
        businessTasks: [],
        compatibleTargets: [],
        prerequisites: ["invoice-read"],
        incompatibleWhen: [],
      },
      proof: {
        enforcement: "DOCUMENTED",
        knownLimitations: ["Customer controls remain authoritative."],
      },
      source: {
        uri: "s3://shape-test-artifacts/artifacts/skill/bundle.json?versionId=test-version",
        immutableRef: "versionId:test-version",
        digest,
        license: "MIT-0",
        provenance: "ORIGINAL",
      },
    });
    const response = {
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify([
              {
                recordId: "record-skill",
                name: "shape.skill.invoice-triage",
                recordType: "SKILL",
                recordVersion: "1.0.0",
                status: "APPROVED",
                description,
                descriptors: {
                  agentSkillsDefinition: { data: "{}" },
                },
              },
            ]),
          },
        ],
      },
    };
    const records = registryRecordsFoundInMcpResponse(response);
    expect(records).toHaveLength(1);
    const record = records[0];
    if (record === undefined) {
      throw new Error("Expected one Registry MCP record.");
    }
    const artifact = exactArtifactReferenceFromMcpRecord(record);
    expect(artifact.digest).toBe(digest);
    expect(() =>
      assertMcpArtifactBoundary("skill.invoice-triage@1.0.0", artifact, {
        expectedBucket: artifact.bucket,
        preparedDigest: digest,
        approvedDigest: digest,
      }),
    ).not.toThrow();
    expect(() =>
      assertMcpArtifactBoundary("skill.invoice-triage@1.0.0", artifact, {
        expectedBucket: artifact.bucket,
        preparedDigest: digest,
        approvedDigest:
          "sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      }),
    ).toThrow(/Registry MCP artifact boundary/);
  });

  it("can bind artifact assumption to explicit customer credentials", async () => {
    const customerCredentials = {
      accessKeyId: "customer-access-key",
      secretAccessKey: "customer-secret-key",
    };
    await assumeConsumerRole(
      "us-west-2",
      "arn:aws:iam::111122223333:role/ConsumerRole",
    );
    await assumeArtifactReaderRole(
      "us-west-2",
      "arn:aws:iam::444455556666:role/CustomerArtifactReaderRole",
      "customer-external-id",
      customerCredentials,
    );

    expect(stsClient).toHaveBeenNthCalledWith(1, { region: "us-west-2" });
    expect(stsClient).toHaveBeenNthCalledWith(2, {
      region: "us-west-2",
      credentials: customerCredentials,
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0].input).toEqual({
      RoleArn: "arn:aws:iam::111122223333:role/ConsumerRole",
      RoleSessionName: "shape-m6-partner-consumer",
      DurationSeconds: 3_600,
    });
    expect(send.mock.calls[1]?.[0].input).toEqual({
      RoleArn: "arn:aws:iam::444455556666:role/CustomerArtifactReaderRole",
      RoleSessionName: "shape-m6-customer-artifact-reader",
      DurationSeconds: 3_600,
      ExternalId: "customer-external-id",
    });
  });

  it("uses consumer credentials only for Registry and artifact credentials only for S3", () => {
    const registryCredentials = { accessKeyId: "registry" };
    const artifactCredentials = { accessKeyId: "artifact" };

    createScopedAwsClients(
      "us-west-2",
      registryCredentials,
      artifactCredentials,
    );

    expect(agentRegistryClient).toHaveBeenCalledWith({
      region: "us-west-2",
      credentials: registryCredentials,
    });
    expect(agentRegistryControlClient).toHaveBeenCalledWith({
      region: "us-west-2",
      credentials: registryCredentials,
    });
    expect(s3Client).toHaveBeenCalledWith({
      region: "us-west-2",
      credentials: artifactCredentials,
    });
  });

  it("uses ambient customer credentials for RAM-shared Registry access", () => {
    const artifactCredentials = { accessKeyId: "artifact" };

    createScopedAwsClients("us-west-2", undefined, artifactCredentials);

    expect(agentRegistryClient).toHaveBeenCalledWith({
      region: "us-west-2",
    });
    expect(agentRegistryControlClient).toHaveBeenCalledWith({
      region: "us-west-2",
    });
    expect(s3Client).toHaveBeenCalledWith({
      region: "us-west-2",
      credentials: artifactCredentials,
    });
  });

  it("requires the artifact-reader role and external ID for customer-direct access", async () => {
    expect(() =>
      resolveEngagementAccessInput({
        registryId: "registry-id",
        artifactBucket: "artifact-bucket",
        artifactReaderRoleArn: "",
      }),
    ).toThrow(
      "--registry-id, --artifact-bucket, and --artifact-reader-role-arn together",
    );
    await expect(
      assumeArtifactReaderRole("us-west-2", "", "customer-external-id"),
    ).rejects.toThrow("CustomerArtifactReaderRoleArn");
    await expect(
      assumeArtifactReaderRole(
        "us-west-2",
        "arn:aws:iam::444455556666:role/CustomerArtifactReaderRole",
        "",
      ),
    ).rejects.toThrow("--artifact-reader-external-id");
    expect(stsClient).not.toHaveBeenCalled();
  });

  it("requires all customer-context resource coordinates together", async () => {
    expect(() =>
      resolveEngagementAccessInput({
        registryId: "registry-id",
      }),
    ).toThrow(
      "--registry-id, --artifact-bucket, and --artifact-reader-role-arn together",
    );
  });

  it("applies only explicit same-asset exact-version overrides", () => {
    const sourceRef = "evaluation-pack.invoice-exception-v1@1.0.0";
    const targetRef = "evaluation-pack.invoice-exception-v1@1.1.0";
    const recipe = {
      components: [{ assetRef: sourceRef, required: true }],
      placements: [{ assetRef: sourceRef, targetPath: "evaluations/p2p" }],
    };
    expect(
      applySelectionOverrides(
        recipe,
        { assetRefOverrides: { [sourceRef]: targetRef } },
        [targetRef],
      ),
    ).toEqual({
      components: [{ assetRef: targetRef, required: true }],
      placements: [{ assetRef: targetRef, targetPath: "evaluations/p2p" }],
    });
    expect(() =>
      applySelectionOverrides(
        recipe,
        {
          assetRefOverrides: {
            [sourceRef]: "skill.invoice-exception-triage@1.1.0",
          },
        },
        ["skill.invoice-exception-triage@1.1.0"],
      ),
    ).toThrow(/same stable asset/);
    expect(() =>
      applySelectionOverrides(
        recipe,
        { assetRefOverrides: { [sourceRef]: targetRef } },
        [],
      ),
    ).toThrow(/explicitly selected/);
  });
});
