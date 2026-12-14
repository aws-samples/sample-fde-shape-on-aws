#!/usr/bin/env node
import { createHash } from "node:crypto";
import process from "node:process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import {
  HeadObjectCommand,
  GetBucketVersioningCommand,
  GetPublicAccessBlockCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { resolveInsideWithoutSymlinks } from "../packages/core/dist/index.js";
import { bindNativeSkill } from "./lib/native-project.mjs";

const SKILL_DIRECTORY = "skills/invoice-exception-triage";

function option(name, fallback) {
  const prefix = `--${name}=`;
  const value = process.argv.slice(2).find((entry) => entry.startsWith(prefix));
  return value?.slice(prefix.length) ?? fallback;
}

function sha256(bytes) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalize(value[key])]),
    );
  }
  return value;
}

function sha256Canonical(value) {
  return sha256(Buffer.from(JSON.stringify(canonicalize(value))));
}

function validateBucketName(bucket) {
  if (
    !/^(?!xn--)(?!.*\.\.)(?!.*\.-)(?!.*-\.)[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(
      bucket,
    )
  ) {
    throw new Error("A valid customer-owned S3 bucket name is required.");
  }
}

export async function stageP2PHarnessSkill({
  customerRepository,
  bucket,
  region,
  evidencePath,
  assetRef,
  planId,
  projectRoot,
  harnessName = "ShapeP2PHarness",
  s3Client = new S3Client({ region }),
}) {
  validateBucketName(bucket);
  const customerRoot = resolve(customerRepository);
  const sourceRoot = join(customerRoot, SKILL_DIRECTORY);
  const manifestPath = await resolveInsideWithoutSymlinks(
    customerRoot,
    ".shape/activation-manifest.json",
  );
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const matches = manifest.entries?.filter(
    (entry) =>
      entry.assetRef.split("@")[0] === "skill.invoice-exception-triage" &&
      (!assetRef || entry.assetRef === assetRef) &&
      (!planId || entry.planId === planId),
  );
  if (matches?.length !== 1)
    throw new Error(
      "Select exactly one activated skill version and plan; ambiguous selections are not allowed.",
    );
  const activation = matches[0];
  const selectedRef = activation.assetRef;
  const version = selectedRef.split("@")[1];
  if (!/^\d+\.\d+\.\d+$/.test(version))
    throw new Error("Unsupported skill version.");
  if (
    activation === undefined ||
    activation.digestVerification?.status !== "VERIFIED" ||
    activation.state !== "UNCHANGED"
  ) {
    throw new Error(
      "The exact skill must be activated and unmodified before staging.",
    );
  }

  const targetDigests = [];
  for (const targetPath of [...activation.targetPaths].sort()) {
    const bytes = await readFile(
      await resolveInsideWithoutSymlinks(customerRoot, targetPath),
    );
    targetDigests.push({ path: targetPath, digest: sha256(bytes) });
  }
  const currentDigest = sha256Canonical(targetDigests);
  if (currentDigest !== activation.currentDigest) {
    throw new Error(
      "The activated skill bytes no longer match the customer manifest.",
    );
  }

  const files = [...activation.targetPaths].sort().map((targetPath) => ({
    absolute: join(customerRoot, targetPath),
    relative: relative(sourceRoot, join(customerRoot, targetPath))
      .split(sep)
      .join("/"),
  }));
  if (
    files.some(
      (file) =>
        file.relative.startsWith("../") ||
        file.relative.startsWith("/") ||
        file.relative === "..",
    )
  )
    throw new Error(
      "Skill files must stay inside the selected skill directory.",
    );
  if (!files.some((file) => file.relative === "SKILL.md")) {
    throw new Error("The skill bundle must contain SKILL.md at its root.");
  }
  const contentDigest = sha256Canonical(
    await Promise.all(
      files.map(async (file) => ({
        path: file.relative,
        digest: sha256(await readFile(file.absolute)),
      })),
    ),
  );
  const prefix = `shape/harness-skills/invoice-exception-triage/${version}/${contentDigest.slice(7)}`;

  // Validate before uploading, not after writing potentially restricted content.
  const [versioning, access] = await Promise.all([
    s3Client.send(new GetBucketVersioningCommand({ Bucket: bucket })),
    s3Client.send(new GetPublicAccessBlockCommand({ Bucket: bucket })),
  ]);
  if (versioning.Status !== "Enabled")
    throw new Error(
      "Enable versioning on the customer-owned skill bucket before staging.",
    );
  if (
    ![
      "BlockPublicAcls",
      "IgnorePublicAcls",
      "BlockPublicPolicy",
      "RestrictPublicBuckets",
    ].every((key) => access.PublicAccessBlockConfiguration?.[key] === true)
  )
    throw new Error(
      "All four S3 Block Public Access settings must be enabled before staging.",
    );

  const objects = [];
  for (const file of files) {
    const body = await readFile(file.absolute);
    const key = `${prefix}/${file.relative}`;
    const fileDigest = sha256(body);
    let response;
    try {
      response = await s3Client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          IfNoneMatch: "*",
          ContentType: file.relative.endsWith(".md")
            ? "text/markdown; charset=utf-8"
            : file.relative.endsWith(".py")
              ? "text/x-python; charset=utf-8"
              : "application/octet-stream",
          Metadata: {
            "shape-asset-ref": selectedRef,
            "shape-content-sha256": fileDigest.slice(7),
          },
        }),
      );
    } catch (error) {
      if (
        error.name !== "PreconditionFailed" &&
        error.$metadata?.httpStatusCode !== 412
      )
        throw error;
      const stored = await s3Client.send(
        new GetObjectCommand({ Bucket: bucket, Key: key }),
      );
      const actual = await stored.Body?.transformToByteArray();
      if (!actual || !Buffer.from(actual).equals(body))
        throw new Error(
          "The content-addressed S3 object already contains different bytes.",
        );
      response = { VersionId: stored.VersionId };
    }
    const head = await s3Client.send(
      new HeadObjectCommand({ Bucket: bucket, Key: key }),
    );
    if (
      head.Metadata?.["shape-content-sha256"] !== fileDigest.slice(7) ||
      head.ContentLength !== body.length
    ) {
      throw new Error(`S3 verification failed for ${file.relative}.`);
    }
    objects.push({
      path: file.relative,
      digest: fileDigest,
      versioned: typeof response.VersionId === "string",
    });
  }

  const result = {
    schemaVersion: "shape.m6-harness-skill-stage.v1",
    assetRef: selectedRef,
    activationDigest: activation.currentDigest,
    contentDigest,
    objectCount: objects.length,
    allObjectsVersioned: objects.every((object) => object.versioned),
    skillUri: `s3://${bucket}/${prefix}/`,
    customerOwnedStore: true,
    deploymentExecuted: false,
    rawCustomerEvidencePublished: false,
  };
  if (!result.allObjectsVersioned) {
    throw new Error("The customer skill bucket must have versioning enabled.");
  }
  if (projectRoot)
    await bindNativeSkill(
      resolve(projectRoot),
      harnessName,
      result.skillUri,
      SKILL_DIRECTORY,
    );
  if (evidencePath !== undefined) {
    const absoluteEvidencePath = resolve(evidencePath);
    await mkdir(dirname(absoluteEvidencePath), { recursive: true });
    await writeFile(
      absoluteEvidencePath,
      `${JSON.stringify(
        {
          ...result,
          skillUri: "CUSTOMER_LOCAL_S3_URI_REDACTED",
        },
        null,
        2,
      )}\n`,
    );
  }
  return result;
}

async function main() {
  const customerRepository = option("customer-repository");
  const bucket = option("bucket");
  const region = option("region", process.env.AWS_REGION ?? "us-west-2");
  const evidencePath = option("evidence");
  if (customerRepository === undefined || bucket === undefined) {
    throw new Error("--customer-repository and --bucket are required.");
  }
  const result = await stageP2PHarnessSkill({
    customerRepository,
    bucket,
    region,
    evidencePath,
    assetRef: option("asset-ref"),
    planId: option("plan-id"),
    projectRoot: option("project-root"),
    harnessName: option("harness-name", "ShapeP2PHarness"),
  });
  process.stdout.write(
    `${JSON.stringify(
      {
        status: "STAGED",
        assetRef: result.assetRef,
        contentDigest: result.contentDigest,
        objectCount: result.objectCount,
        skillUri: result.skillUri,
        nextStep:
          "The --project-root option binds the S3 skill in harness.yaml; then run the pinned CLI's build and review the deploy plan.",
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
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
