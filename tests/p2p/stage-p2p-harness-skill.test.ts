import { createHash } from "node:crypto";
import { cp, mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, test } from "vitest";

import { stageP2PHarnessSkill } from "../../scripts/stage-p2p-harness-skill.mjs";

const root = resolve(import.meta.dirname, "../..");

function sha256(bytes: Buffer | string) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }
  return value;
}

async function fixture() {
  const workspace = await mkdtemp(join(tmpdir(), "shape-m6-skill-"));
  const customerRoot = join(workspace, "customer-repository");
  const skillRoot = join(customerRoot, "skills/invoice-exception-triage");
  await mkdir(join(customerRoot, ".shape"), { recursive: true });
  await cp(join(root, "assets/p2p/skill-invoice-exception-triage"), skillRoot, {
    recursive: true,
  });
  const targetPaths = [
    "skills/invoice-exception-triage/SKILL.md",
    "skills/invoice-exception-triage/references/output-contract.md",
    "skills/invoice-exception-triage/scripts/calculate_tolerance.py",
  ];
  const entries = await Promise.all(
    targetPaths.map(async (path) => ({
      path,
      digest: sha256(await readFile(join(customerRoot, path))),
    })),
  );
  const currentDigest = sha256(JSON.stringify(canonicalize(entries)));
  await writeFile(
    join(customerRoot, ".shape/activation-manifest.json"),
    `${JSON.stringify({
      schemaVersion: "shape.activation-manifest.v1",
      manifestRevision: 1,
      entries: [
        {
          assetRef: "skill.invoice-exception-triage@1.0.0",
          currentDigest,
          targetPaths,
          state: "UNCHANGED",
          digestVerification: { status: "VERIFIED" },
        },
      ],
    })}\n`,
  );
  return { workspace, customerRoot };
}

describe("M6 Harness skill staging", () => {
  test("uploads and verifies the exact activated skill under a content-addressed prefix", async () => {
    const { workspace, customerRoot } = await fixture();
    const uploaded = new Map<
      string,
      { body: Buffer; metadata: Record<string, string>; versionId: string }
    >();
    const s3Client = {
      send: async (command: {
        input: {
          Key: string;
          Body?: Uint8Array;
          Metadata?: Record<string, string>;
        };
      }) => {
        if (command.constructor.name === "GetBucketVersioningCommand")
          return { Status: "Enabled" };
        if (command.constructor.name === "GetPublicAccessBlockCommand")
          return {
            PublicAccessBlockConfiguration: {
              BlockPublicAcls: true,
              IgnorePublicAcls: true,
              BlockPublicPolicy: true,
              RestrictPublicBuckets: true,
            },
          };
        const key = command.input.Key;
        if (command.constructor.name === "PutObjectCommand") {
          uploaded.set(key, {
            body: Buffer.from(command.input.Body ?? []),
            metadata: command.input.Metadata ?? {},
            versionId: "version-1",
          });
          return { VersionId: "version-1" };
        }
        const object = uploaded.get(key);
        if (object === undefined) throw new Error("missing object");
        return {
          Metadata: object.metadata,
          ContentLength: object.body.length,
        };
      },
    };
    const evidencePath = join(workspace, "evidence.json");

    const result = await stageP2PHarnessSkill({
      customerRepository: customerRoot,
      bucket: "customer-delivery-artifacts",
      region: "us-west-2",
      evidencePath,
      s3Client: s3Client as never,
    });

    expect(result).toMatchObject({
      assetRef: "skill.invoice-exception-triage@1.0.0",
      objectCount: 3,
      allObjectsVersioned: true,
      customerOwnedStore: true,
    });
    expect(result.skillUri).toMatch(
      /^s3:\/\/customer-delivery-artifacts\/shape\/harness-skills\/invoice-exception-triage\/1\.0\.0\/[a-f0-9]{64}\/$/,
    );
    const evidence = JSON.parse(await readFile(evidencePath, "utf8"));
    expect(evidence.skillUri).toBe("CUSTOMER_LOCAL_S3_URI_REDACTED");
  });

  test("rejects customer-modified skill bytes", async () => {
    const { customerRoot } = await fixture();
    await writeFile(
      join(customerRoot, "skills/invoice-exception-triage/SKILL.md"),
      "modified\n",
    );
    await expect(
      stageP2PHarnessSkill({
        customerRepository: customerRoot,
        bucket: "customer-delivery-artifacts",
        region: "us-west-2",
        s3Client: {} as never,
      }),
    ).rejects.toThrow("no longer match");
  });

  test("does not upload to a bucket lacking the public-access gate", async () => {
    const { customerRoot } = await fixture();
    const writes: string[] = [];
    await expect(
      stageP2PHarnessSkill({
        customerRepository: customerRoot,
        bucket: "customer-delivery-artifacts",
        region: "us-west-2",
        s3Client: {
          send: async (command: { constructor: { name: string } }) => {
            if (command.constructor.name === "PutObjectCommand")
              writes.push("upload");
            return command.constructor.name === "GetBucketVersioningCommand"
              ? { Status: "Enabled" }
              : {};
          },
        } as never,
      }),
    ).rejects.toThrow("Block Public Access");
    expect(writes).toEqual([]);
  });
});
