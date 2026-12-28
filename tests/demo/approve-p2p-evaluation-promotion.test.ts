import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  GetRegistryRecordCommand,
  UpdateRegistryRecordStatusCommand,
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
import { approveP2PEvaluationPromotion } from "../../scripts/approve-p2p-evaluation-promotion.mjs";
import { prepareP2PEvaluationPromotion } from "../../scripts/prepare-p2p-evaluation-promotion.mjs";

const aws = vi.hoisted(() => ({
  constructed: [] as string[],
  assumedRoleArns: [] as string[],
  events: [] as string[],
  approved: false,
  pendingRecord: undefined as Record<string, unknown> | undefined,
  artifactBytes: undefined as Uint8Array | undefined,
  artifactVersionId: "artifact-version-1",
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
                { OutputKey: "RegistryId", OutputValue: "registry-1" },
                {
                  OutputKey: "ArtifactBucketName",
                  OutputValue: "artifact-bucket",
                },
                {
                  OutputKey: "PublisherRoleArn",
                  OutputValue: "arn:aws:iam::111122223333:role/publisher",
                },
                {
                  OutputKey: "CuratorRoleArn",
                  OutputValue: "arn:aws:iam::111122223333:role/curator",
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

      async send(command: AssumeRoleCommand) {
        aws.assumedRoleArns.push(command.input.RoleArn!);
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
        if (command instanceof GetRegistryRecordCommand) {
          aws.events.push("registry:get");
          return {
            ...aws.pendingRecord,
            status: aws.approved ? "APPROVED" : "PENDING_APPROVAL",
            updatedAt: new Date("2026-09-27T22:00:00Z"),
          };
        }
        if (command instanceof UpdateRegistryRecordStatusCommand) {
          aws.events.push("registry:approve");
          aws.approved = true;
          return {
            recordId: "record-1",
            status: "APPROVED",
            updatedAt: new Date("2026-09-27T22:00:00Z"),
          };
        }
        throw new Error("Unexpected Registry command.");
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
          throw new Error("Unexpected S3 command.");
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

const sourceAssetRef = "evaluation-pack.invoice-exception-v1@1.0.3";
const promotedAssetRef = "evaluation-pack.invoice-exception-v1@1.1.3";
const candidateRelativePath =
  "customer-repository/.shape/promotion/evaluation-pack-v1-1/candidate.json";

async function preparedWorkspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "shape-approve-promotion-"));
  const proofDirectory = join(root, "customer-repository/.shape/proofs");
  await mkdir(proofDirectory, { recursive: true });
  await mkdir(join(root, "evidence"), { recursive: true });

  const proofBody = {
    schemaVersion: "shape.proof-attestation.v1" as const,
    assetRef: sourceAssetRef,
    planId: uuidV5("approve-promotion-plan", UUID_NAMESPACE_URL),
    manifestRef: sha256Bytes("approve-promotion-manifest"),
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
        evidenceRef: sha256Bytes("approve-promotion-evidence"),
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

async function writeSubmissionSummary(workspace: string) {
  const [prepared] = await preparePortfolio(
    join(workspace, "synthetic-reproduction/portfolio.json"),
  );
  if (prepared === undefined) throw new Error("Missing prepared asset.");
  const preparation = JSON.parse(
    await readFile(
      join(workspace, "evidence/promotion-preparation.json"),
      "utf8",
    ),
  ) as { candidateId: string };
  const candidateBytes = await readFile(join(workspace, candidateRelativePath));
  const artifact = {
    bucket: "artifact-bucket",
    key: "artifacts/evaluation_pack/invoice-exception-v1/1.1.3/bundle.json",
    versionId: aws.artifactVersionId,
  };
  const serialized = serializeRegistryRecord(
    bindPortfolioAsset(prepared, artifact),
  );
  const summary = {
    schemaVersion: "shape.p2p-publication-submission-summary.v1",
    status: "PENDING_APPROVAL",
    assetRef: promotedAssetRef,
    candidate: {
      path: candidateRelativePath,
      candidateId: preparation.candidateId,
      digest: sha256Bytes(candidateBytes),
    },
    executabilityGate: {
      path: "evidence/promotion-regression.json",
      outcome: "PASS",
      candidateDigest: sha256Bytes(candidateBytes),
      artifactDigest: prepared.digest,
      execution: "DETERMINISTIC_ORACLE_SELF_TEST",
      observedModelOutput: false,
      modelQualityClaimed: false,
    },
    preparedArtifact: {
      portfolioPath: "synthetic-reproduction/portfolio.json",
      digest: prepared.digest,
      ...artifact,
    },
    registry: {
      registryId: "registry-1",
      recordId: "record-1",
      recordArn:
        "arn:aws:agent-registry:us-west-2:111122223333:registry/registry-1/record/record-1",
      name: stableAssetId(prepared.template),
      recordType: serialized.recordType,
      recordVersion: prepared.template.version,
      status: "PENDING_APPROVAL",
    },
    priorRevisionRemainedDiscoverableDuringReview: true,
    customerDataIncluded: false,
    customerIdentifiersIncluded: false,
    rawCustomerEvidenceIncluded: false,
  };
  await writeFile(
    join(workspace, "evidence/publication-submission-summary.json"),
    `${canonicalizeJson(summary)}\n`,
  );
  aws.pendingRecord = {
    ...summary.registry,
    descriptors: serialized.descriptors,
  };
  aws.artifactBytes = prepared.bytes;
  return { prepared, summary };
}

function approvalOptions(workspace: string, dryRun: boolean) {
  return {
    workspace,
    region: "us-west-2",
    stackName: "ShapePartnerPortfolio",
    statusReason: "Independent curator review completed.",
    dryRun,
  } as const;
}

beforeEach(() => {
  aws.constructed.length = 0;
  aws.assumedRoleArns.length = 0;
  aws.events.length = 0;
  aws.approved = false;
  aws.pendingRecord = undefined;
  aws.artifactBytes = undefined;
});

describe("P2P evaluation promotion approval", () => {
  it("validates the pinned candidate and artifact offline in dry-run", async () => {
    const root = await preparedWorkspace();
    await writeSubmissionSummary(root);

    await expect(
      approveP2PEvaluationPromotion(approvalOptions(root, true)),
    ).resolves.toEqual({
      status: "VALIDATED",
      assetRef: promotedAssetRef,
      executabilityGate: "PASS",
      candidateDigestVerified: true,
      preparedArtifactDigestVerified: true,
      registryStatus: "NOT_READ",
      artifactStatus: "NOT_READ",
    });
    expect(aws.constructed).toEqual([]);
  });

  it("rejects a candidate changed after publisher submission", async () => {
    const root = await preparedWorkspace();
    await writeSubmissionSummary(root);
    const candidatePath = join(root, candidateRelativePath);
    await writeFile(
      candidatePath,
      `${await readFile(candidatePath, "utf8")}\n`,
    );

    await expect(
      approveP2PEvaluationPromotion(approvalOptions(root, true)),
    ).rejects.toThrow(/submission summary does not match/i);
    expect(aws.constructed).toEqual([]);
  });

  it("verifies pending descriptor and exact S3 bytes before curator approval", async () => {
    const root = await preparedWorkspace();
    await writeSubmissionSummary(root);

    await expect(
      approveP2PEvaluationPromotion(approvalOptions(root, false)),
    ).resolves.toMatchObject({
      status: "APPROVED",
      descriptorVerified: true,
      exactVersionedArtifactVerified: true,
    });
    expect(aws.assumedRoleArns).toEqual([
      "arn:aws:iam::111122223333:role/curator",
    ]);
    expect(aws.assumedRoleArns).not.toContain(
      "arn:aws:iam::111122223333:role/publisher",
    );
    expect(aws.events.indexOf("s3:get-version")).toBeLessThan(
      aws.events.indexOf("registry:approve"),
    );
    expect(
      JSON.parse(
        await readFile(
          join(root, "evidence/publication-approval-summary.json"),
          "utf8",
        ),
      ),
    ).toMatchObject({
      status: "APPROVED",
      descriptorVerified: true,
      exactVersionedArtifactVerified: true,
    });
  });

  it("recovers approval after remote success before the local receipt", async () => {
    const root = await preparedWorkspace();
    await writeSubmissionSummary(root);
    aws.approved = true;

    await expect(
      approveP2PEvaluationPromotion(approvalOptions(root, false)),
    ).resolves.toMatchObject({
      status: "APPROVED",
      descriptorVerified: true,
      exactVersionedArtifactVerified: true,
    });
    expect(aws.events).not.toContain("registry:approve");
    expect(aws.events).toContain("s3:get-version");
    expect(
      JSON.parse(
        await readFile(
          join(root, "evidence/publication-approval-summary.json"),
          "utf8",
        ),
      ),
    ).toMatchObject({
      status: "APPROVED",
      descriptorVerified: true,
      exactVersionedArtifactVerified: true,
    });
  });

  it("does not approve when the exact S3 version bytes differ", async () => {
    const root = await preparedWorkspace();
    await writeSubmissionSummary(root);
    aws.artifactBytes = Buffer.from("different artifact bytes", "utf8");

    await expect(
      approveP2PEvaluationPromotion(approvalOptions(root, false)),
    ).rejects.toThrow(/exact versioned S3 bytes/i);
    expect(aws.events).not.toContain("registry:approve");
  });

  it("does not approve when the pending Registry descriptor differs", async () => {
    const root = await preparedWorkspace();
    await writeSubmissionSummary(root);
    aws.pendingRecord = {
      ...aws.pendingRecord,
      descriptors: { custom: { data: '{"different":true}' } },
    };

    await expect(
      approveP2PEvaluationPromotion(approvalOptions(root, false)),
    ).rejects.toThrow(/Registry record does not match/i);
    expect(aws.events).not.toContain("s3:get-version");
    expect(aws.events).not.toContain("registry:approve");
  });
});
