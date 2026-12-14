import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  BatchGetDiscoverableRegistryRecordCommand,
  ListDiscoverableRegistryRecordsCommand,
} from "@aws-sdk/client-agent-registry";
import {
  GetRegistryRecordCommand,
  ListRegistryRecordsCommand,
} from "@aws-sdk/client-agent-registry-control";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { AssumeRoleCommand } from "@aws-sdk/client-sts";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  bindPortfolioAsset,
  canonicalizeJson,
  preparePortfolio,
  serializeRegistryRecord,
  sha256Bytes,
  stableAssetId,
  UUID_NAMESPACE_URL,
  uuidV5,
} from "../../packages/core/dist/index.js";
import { prepareP2PEvaluationPromotion } from "../../scripts/prepare-p2p-evaluation-promotion.mjs";
import { publishP2PEvaluationPromotion } from "../../scripts/publish-p2p-evaluation-promotion.mjs";

const aws = vi.hoisted(() => ({
  constructed: [] as string[],
  events: [] as string[],
  currentRecord: undefined as Record<string, unknown> | undefined,
  artifactBytes: undefined as Uint8Array | undefined,
  artifactVersionId: "artifact-version",
  priorName: undefined as string | undefined,
}));

vi.mock("@aws-sdk/client-agent-registry", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@aws-sdk/client-agent-registry")>();
  return {
    ...actual,
    AgentRegistryClient: class {
      constructor() {
        aws.constructed.push("registry-data");
      }

      async send(command: unknown) {
        if (command instanceof ListDiscoverableRegistryRecordsCommand) {
          aws.events.push("discovery:list");
          return {
            registryRecords:
              aws.priorName === undefined
                ? []
                : [
                    {
                      recordId: "prior-record",
                      name: aws.priorName,
                      recordType: "CUSTOM",
                      recordVersion: "1.0.1",
                      status: "APPROVED",
                    },
                  ],
          };
        }
        if (command instanceof BatchGetDiscoverableRegistryRecordCommand) {
          aws.events.push("discovery:get");
          return {
            registryRecords: [
              {
                recordId: "prior-record",
                name: aws.priorName,
                recordType: "CUSTOM",
                recordVersion: "1.0.1",
                status: "APPROVED",
                descriptors: { custom: { data: "{}" } },
              },
            ],
            errors: [],
          };
        }
        throw new Error("Unexpected Registry data command.");
      }
    },
  };
});

vi.mock("@aws-sdk/client-cloudformation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@aws-sdk/client-cloudformation")>();
  return {
    ...actual,
    CloudFormationClient: class {
      constructor() {
        aws.constructed.push("cloudformation");
      }

      async send() {
        return {
          Stacks: [
            {
              Outputs: [
                { OutputKey: "RegistryId", OutputValue: "registry" },
                {
                  OutputKey: "ArtifactBucketName",
                  OutputValue: "artifact-bucket",
                },
                {
                  OutputKey: "PublisherRoleArn",
                  OutputValue: "publisher-role",
                },
              ],
            },
          ],
        };
      }
    },
  };
});

vi.mock("@aws-sdk/client-sts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-sts")>();
  return {
    ...actual,
    STSClient: class {
      constructor() {
        aws.constructed.push("sts");
      }

      async send(command: unknown) {
        if (!(command instanceof AssumeRoleCommand)) {
          throw new Error("Unexpected STS command.");
        }
        return {
          Credentials: {
            AccessKeyId: "access-key",
            SecretAccessKey: "secret-key",
            SessionToken: "session-token",
          },
        };
      }
    },
  };
});

vi.mock("@aws-sdk/client-agent-registry-control", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@aws-sdk/client-agent-registry-control")
    >();
  return {
    ...actual,
    AgentRegistryControlClient: class {
      constructor() {
        aws.constructed.push("registry-control");
      }

      async send(command: unknown) {
        if (command instanceof ListRegistryRecordsCommand) {
          aws.events.push("registry:list");
          return {
            registryRecords:
              aws.currentRecord === undefined
                ? []
                : [
                    {
                      recordId: aws.currentRecord.recordId,
                      name: aws.currentRecord.name,
                    },
                  ],
          };
        }
        if (command instanceof GetRegistryRecordCommand) {
          aws.events.push("registry:get");
          return aws.currentRecord;
        }
        aws.events.push("registry:mutation");
        throw new Error("Recovery must not replay Registry mutations.");
      }
    },
  };
});

vi.mock("@aws-sdk/client-s3", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-s3")>();
  return {
    ...actual,
    S3Client: class {
      constructor() {
        aws.constructed.push("s3");
      }

      async send(command: unknown) {
        if (!(command instanceof GetObjectCommand)) {
          throw new Error("Recovery must not replay the artifact upload.");
        }
        aws.events.push("s3:get-version");
        return {
          VersionId: aws.artifactVersionId,
          Body: aws.artifactBytes,
        };
      }
    },
  };
});

const sourceAssetRef = "evaluation-pack.invoice-exception-v1@1.0.1";
const promotedAssetRef = "evaluation-pack.invoice-exception-v1@1.1.1";

async function preparedWorkspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "shape-publish-promotion-"));
  const proofDirectory = join(root, "customer-repository/.shape/proofs");
  await mkdir(proofDirectory, { recursive: true });
  await mkdir(join(root, "evidence"), { recursive: true });

  const proofBody = {
    schemaVersion: "shape.proof-attestation.v1" as const,
    assetRef: sourceAssetRef,
    planId: uuidV5("publish-promotion-plan", UUID_NAMESPACE_URL),
    manifestRef: sha256Bytes("publish-promotion-manifest"),
    podAlias: "pod-alpha",
    engagementRef: "eng-demo0001",
    assessedAt: "2026-09-27T20:00:00Z",
    result: "PROVEN" as const,
    eligibleForPartnerEvidence: true,
    checks: [
      {
        checkId: "evaluation-gate",
        checkType: "EVALUATION" as const,
        required: true,
        outcome: "PASS" as const,
        evidenceRef: sha256Bytes("publish-promotion-evidence"),
      },
    ],
    integrity: { overrideUsed: false },
    evidenceBoundary: {
      rawEvidenceIncluded: false as const,
      customerIdentifiersIncluded: false as const,
      promptsIncluded: false as const,
      tracesIncluded: false as const,
    },
  };
  const proof = {
    attestationId: uuidV5(canonicalizeJson(proofBody), UUID_NAMESPACE_URL),
    ...proofBody,
  };
  const serializedProof = `${canonicalizeJson(proof)}\n`;
  await writeFile(
    join(proofDirectory, `${proof.attestationId}.json`),
    serializedProof,
  );
  await writeFile(
    join(root, "evidence/proof-attestation.json"),
    serializedProof,
  );

  await prepareP2PEvaluationPromotion({
    workspace: root,
    preparedAt: "2026-09-27T21:00:00Z",
    preparedByAlias: "partner-builder",
  });
  return root;
}

function dryRunOptions(workspace: string) {
  return {
    workspace,
    region: "us-west-2",
    stackName: "must-not-be-read-offline",
    publishedAt: "2026-09-27T22:00:00Z",
    podAlias: "pod-alpha",
    engagementRef: "eng-demo0001",
    dryRun: true,
  } as const;
}

function publishOptions(workspace: string) {
  return { ...dryRunOptions(workspace), dryRun: false } as const;
}

async function configureRecoveredPromotion(
  workspace: string,
  status: "PENDING_APPROVAL" | "APPROVED",
) {
  const [prepared] = await preparePortfolio(
    join(workspace, "synthetic-reproduction/portfolio.json"),
  );
  if (prepared === undefined) throw new Error("Missing prepared asset.");
  const artifact = {
    bucket: "artifact-bucket",
    key: "artifacts/evaluation_pack/invoice-exception-v1/1.1.1/bundle.json",
    versionId: aws.artifactVersionId,
  };
  const serialized = serializeRegistryRecord(
    bindPortfolioAsset(prepared, artifact),
  );
  aws.currentRecord = {
    recordId: "record",
    recordArn: "record-reference",
    name: stableAssetId(prepared.template),
    recordType: serialized.recordType,
    recordVersion: prepared.template.version,
    status,
    descriptors: serialized.descriptors,
  };
  aws.artifactBytes = prepared.bytes;
  aws.priorName = serialized.name;
}

beforeEach(() => {
  aws.constructed.length = 0;
  aws.events.length = 0;
  aws.currentRecord = undefined;
  aws.artifactBytes = undefined;
  aws.priorName = undefined;
});

describe("P2P evaluation promotion publisher", () => {
  it("contains no curator capability or curator-role assumption", async () => {
    const source = await readFile(
      resolve("scripts/publish-p2p-evaluation-promotion.mjs"),
      "utf8",
    );

    expect(source).not.toContain("RegistryCurator");
    expect(source).not.toContain("CuratorRoleArn");
  });

  it("accepts the generated 1.1.1 portfolio without constructing AWS clients", async () => {
    const root = await preparedWorkspace();

    await expect(
      publishP2PEvaluationPromotion(dryRunOptions(root)),
    ).resolves.toEqual({
      status: "VALIDATED",
      assetRef: promotedAssetRef,
      executabilityGate: "PASS",
      artifactStatus: "NOT_UPLOADED",
      registryStatus: "NOT_UPDATED",
    });
  });

  it("rejects every invalid promotion preparation boundary", async () => {
    const root = await preparedWorkspace();
    const preparationPath = join(root, "evidence/promotion-preparation.json");
    const preparation = JSON.parse(
      await readFile(preparationPath, "utf8"),
    ) as Record<string, unknown>;
    const invalidPreparations = [
      { sourceAssetRef: "evaluation-pack.other@1.0.0" },
      { proposedAssetRef: "evaluation-pack.invoice-exception-v1@1.2.0" },
      { reproduction: "CUSTOMER_COPY" },
      { customerFilesCopied: true },
    ];

    for (const invalid of invalidPreparations) {
      await writeFile(
        preparationPath,
        `${canonicalizeJson({ ...preparation, ...invalid })}\n`,
      );
      await expect(
        publishP2PEvaluationPromotion(dryRunOptions(root)),
      ).rejects.toThrow("The promotion preparation evidence is invalid.");
    }
  });

  it("rejects a portfolio that is not exclusively the generated 1.1.1 asset", async () => {
    const root = await preparedWorkspace();
    const sourcePortfolio = resolve("assets/p2p/portfolio.json");

    await expect(
      publishP2PEvaluationPromotion({
        ...dryRunOptions(root),
        portfolio: sourcePortfolio,
      }),
    ).rejects.toThrow(
      "The generated portfolio must contain only version 1.1.1.",
    );
  });

  it.each(["PENDING_APPROVAL", "APPROVED"] as const)(
    "recovers an exact %s publication after remote success before the local receipt",
    async (status) => {
      const root = await preparedWorkspace();
      await configureRecoveredPromotion(root, status);

      await expect(
        publishP2PEvaluationPromotion(publishOptions(root)),
      ).resolves.toMatchObject({
        status: "SUBMITTED",
        artifactStatus: "ALREADY_UPLOADED",
        registryStatus: status,
      });
      expect(aws.events).not.toContain("registry:mutation");
      expect(aws.events).toContain("s3:get-version");
      expect(
        JSON.parse(
          await readFile(
            join(root, "evidence/publication-submission-summary.json"),
            "utf8",
          ),
        ),
      ).toMatchObject({
        status: "PENDING_APPROVAL",
        assetRef: promotedAssetRef,
        priorRevisionRemainedDiscoverableDuringReview: true,
      });
    },
  );

  it("rejects recovered publication when the exact versioned bytes differ", async () => {
    const root = await preparedWorkspace();
    await configureRecoveredPromotion(root, "PENDING_APPROVAL");
    aws.artifactBytes = Buffer.from("different artifact bytes", "utf8");

    await expect(
      publishP2PEvaluationPromotion(publishOptions(root)),
    ).rejects.toThrow(/exact versioned S3 artifact/i);
    await expect(
      readFile(
        join(root, "evidence/publication-submission-summary.json"),
        "utf8",
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(aws.events).not.toContain("registry:mutation");
  });
});
