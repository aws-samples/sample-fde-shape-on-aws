import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  canonicalizeJson,
  createEvidenceExportPreview,
  createPartnerEvent,
  deriveProvenEvent,
  sha256Bytes,
  UUID_NAMESPACE_URL,
  uuidV5,
  type ProofAttestation,
  type EvidenceExportApproval,
} from "../../packages/core/dist/index.js";
import { persistP2PEvidence } from "../../scripts/persist-p2p-evidence.mjs";

const aws = vi.hoisted(() => ({
  collisionBody: "MATCH" as "MATCH" | "MISMATCH",
  commands: [] as unknown[],
  putBodies: new Map<string, Uint8Array>(),
  cloudCalls: 0,
  stsCalls: 0,
}));

vi.mock("@aws-sdk/client-cloudformation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@aws-sdk/client-cloudformation")>();
  return {
    ...actual,
    CloudFormationClient: class {
      async send() {
        aws.cloudCalls += 1;
        return {
          Stacks: [
            {
              StackId:
                "arn:aws:cloudformation:us-west-2:111122223333:stack/ShapePartnerPortfolio/owned",
              Outputs: [
                {
                  OutputKey: "EvidenceBucketName",
                  OutputValue: "evidence-bucket",
                },
                {
                  OutputKey: "EvidenceWriterRoleArn",
                  OutputValue: "arn:aws:iam::111122223333:role/evidence-writer",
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
      async send() {
        aws.stsCalls += 1;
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

vi.mock("@aws-sdk/client-s3", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-s3")>();
  return {
    ...actual,
    S3Client: class {
      async send(command: unknown) {
        aws.commands.push(command);
        if (command instanceof PutObjectCommand) {
          const key = command.input.Key!;
          aws.putBodies.set(key, Buffer.from(command.input.Body as Uint8Array));
          throw {
            name: "PreconditionFailed",
            $metadata: { httpStatusCode: 412 },
          };
        }
        if (command instanceof GetObjectCommand) {
          const intended = aws.putBodies.get(command.input.Key!)!;
          const bytes =
            aws.collisionBody === "MATCH"
              ? intended
              : Buffer.from("different evidence\n", "utf8");
          return {
            Body: {
              async transformToByteArray() {
                return bytes;
              },
            },
          };
        }
        throw new Error("Unexpected S3 command.");
      }
    },
  };
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "shape-persist-evidence-"));
  const eventDirectory = join(root, "events");
  await mkdir(eventDirectory);
  const body = {
    schemaVersion: "shape.proof-attestation.v1" as const,
    assetRef: "evaluation-pack.invoice-exception-v1@1.0.0",
    planId: uuidV5("plan", UUID_NAMESPACE_URL),
    manifestRef: sha256Bytes("manifest"),
    podAlias: "pod-alpha",
    engagementRef: "eng-demo0001",
    assessedAt: "2026-09-27T20:00:00Z",
    result: "PROVEN" as const,
    eligibleForPartnerEvidence: true,
    checks: [
      {
        checkId: "quality-gate",
        checkType: "EVALUATION" as const,
        required: true,
        outcome: "PASS" as const,
        evidenceRef: sha256Bytes("evaluation"),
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
  const attestation: ProofAttestation = {
    attestationId: uuidV5(canonicalizeJson(body), UUID_NAMESPACE_URL),
    ...body,
  };
  const event = deriveProvenEvent(attestation, { source: "SHAPE_CLI" });
  await writeFile(
    join(eventDirectory, `${event.eventId}.json`),
    `${canonicalizeJson(event)}\n`,
  );
  const attestationPath = join(root, "proof-attestation.json");
  await writeFile(attestationPath, `${canonicalizeJson(attestation)}\n`);
  const preview = await createEvidenceExportPreview({
    destination: {
      accountId: "111122223333",
      region: "us-west-2",
      stackName: "ShapePartnerPortfolio",
    },
    events: [event],
    attestation,
  });
  const approval: EvidenceExportApproval = {
    schemaVersion: "shape.evidence-export-approval.v1",
    previewRef: preview.previewRef,
    approvedByAlias: "curator-alpha",
    approvedAt: "2026-11-16T12:00:00Z",
    disclosureBasis: "SYNTHETIC",
  };
  return { root, eventDirectory, attestationPath, preview, approval };
}

describe("partner evidence persistence", () => {
  beforeEach(() => {
    aws.collisionBody = "MATCH";
    aws.commands.length = 0;
    aws.putBodies.clear();
    aws.cloudCalls = 0;
    aws.stsCalls = 0;
  });

  it("validates the event and attestation chain without AWS in dry-run", async () => {
    const input = await fixture();
    await expect(
      persistP2PEvidence({
        region: "us-west-2",
        stackName: "unused",
        partnerAccountId: "111122223333",
        eventDirectory: input.eventDirectory,
        attestationPath: input.attestationPath,
        dryRun: true,
      }),
    ).resolves.toMatchObject({
      status: "VALIDATED",
      eventCount: 1,
      attestationCount: 1,
      recorded: 0,
      alreadyRecorded: 0,
      exportPreview: {
        rawEvidenceIncluded: false,
        proofClassification: "LEGACY_OPERATOR_ATTESTED",
      },
    });
  });

  it("rejects an attestation with no matching proof event", async () => {
    const input = await fixture();
    const event = createPartnerEvent({
      eventType: "SHAPE.AssetDiscovered",
      occurredAt: "2026-09-27T20:00:00Z",
      assetRef: "evaluation-pack.invoice-exception-v1@1.0.0",
      podAlias: "pod-alpha",
      engagementRef: "eng-demo0001",
      source: "SHAPE_MCP",
    });
    const names = await readdir(input.eventDirectory);
    for (const name of names) {
      await rm(join(input.eventDirectory, name));
    }
    await writeFile(
      join(input.eventDirectory, `${event.eventId}.json`),
      `${canonicalizeJson(event)}\n`,
    );
    await expect(
      persistP2PEvidence({
        region: "us-west-2",
        stackName: "unused",
        partnerAccountId: "111122223333",
        eventDirectory: input.eventDirectory,
        attestationPath: input.attestationPath,
        dryRun: true,
      }),
    ).rejects.toThrow(/no matching lifecycle event/);
  });

  it("returns already recorded only after matching exact existing bytes", async () => {
    const input = await fixture();

    await expect(
      persistP2PEvidence({
        region: "us-west-2",
        stackName: "ShapePartnerPortfolio",
        partnerAccountId: "111122223333",
        approval: input.approval,
        eventDirectory: input.eventDirectory,
        attestationPath: input.attestationPath,
        dryRun: false,
      }),
    ).resolves.toMatchObject({
      status: "PERSISTED",
      eventCount: 1,
      attestationCount: 1,
      recorded: 0,
      alreadyRecorded: 2,
      exportPreviewRef: input.preview.previewRef,
    });

    expect(
      aws.commands.filter((command) => command instanceof PutObjectCommand),
    ).toHaveLength(2);
    expect(
      aws.commands.filter((command) => command instanceof GetObjectCommand),
    ).toHaveLength(2);
    for (const command of aws.commands) {
      if (command instanceof PutObjectCommand) {
        expect(command.input.IfNoneMatch).toBe("*");
      }
    }
  });

  it("rejects a conditional-put collision with different existing bytes", async () => {
    const input = await fixture();
    aws.collisionBody = "MISMATCH";

    await expect(
      persistP2PEvidence({
        region: "us-west-2",
        stackName: "ShapePartnerPortfolio",
        partnerAccountId: "111122223333",
        approval: input.approval,
        eventDirectory: input.eventDirectory,
        attestationPath: input.attestationPath,
        dryRun: false,
      }),
    ).rejects.toThrow(
      /already exists with different bytes \(expected sha256:[0-9a-f]{64}, observed sha256:[0-9a-f]{64}\)/,
    );
  });

  it("denies unapproved export before any AWS call", async () => {
    const input = await fixture();
    await expect(
      persistP2PEvidence({
        region: "us-west-2",
        stackName: "ShapePartnerPortfolio",
        partnerAccountId: "111122223333",
        eventDirectory: input.eventDirectory,
        attestationPath: input.attestationPath,
        dryRun: false,
      }),
    ).rejects.toThrow(/explicit disclosure approval/);
    expect(aws.cloudCalls).toBe(0);
    expect(aws.stsCalls).toBe(0);
    expect(aws.commands).toHaveLength(0);
  });

  it("denies an approval for another partner account before any AWS call", async () => {
    const input = await fixture();
    await expect(
      persistP2PEvidence({
        region: "us-west-2",
        stackName: "ShapePartnerPortfolio",
        partnerAccountId: "444455556666",
        eventDirectory: input.eventDirectory,
        attestationPath: input.attestationPath,
        approval: input.approval,
        dryRun: false,
      }),
    ).rejects.toThrow(/explicit disclosure approval/);
    expect(aws.cloudCalls).toBe(0);
  });
});
