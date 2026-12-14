#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  canonicalizeJson,
  sha256Bytes,
  UUID_NAMESPACE_URL,
  uuidV5,
} from "../packages/core/dist/index.js";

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

export async function recordBuilderSession({
  request,
  discovery,
  output,
  recordedAt,
  surface = "CODEX_CLI",
}) {
  const [requestBytes, discoveryBytes] = await Promise.all([
    readFile(resolve(request)),
    readFile(resolve(discovery)),
  ]);
  const receipt = JSON.parse(discoveryBytes.toString("utf8"));
  const requestDigest = sha256Bytes(requestBytes);
  if (
    receipt.schemaVersion !== "shape.builder-discovery.v1" ||
    receipt.requestDigest !== requestDigest ||
    receipt.registryTool !== "search_discoverable_registry_records" ||
    receipt.rawPromptStored !== false ||
    receipt.rawRegistryResponseStored !== false
  ) {
    throw new Error(
      "The coding-agent session inputs do not match the sanitized discovery receipt.",
    );
  }
  const body = {
    surface,
    freshSession: true,
    requestDigest,
    discoveryId: required(receipt.discoveryId, "discoveryId"),
    discoveryDigest: sha256Bytes(discoveryBytes),
    registryMcpTool: receipt.registryTool,
    shapeVerificationTool: "shape_verify_registry_candidates",
    humanSelectionDeferred: true,
    operatorAttested: true,
    independentTranscriptVerification: false,
    rawPromptStored: false,
    rawTranscriptStored: false,
    rawRegistryResponseStored: false,
    customerIdentifiersIncluded: false,
    liveResourceCoordinatesIncluded: false,
    recordedAt: required(recordedAt, "--recorded-at"),
  };
  const evidence = {
    schemaVersion: "shape.builder-session.v1",
    sessionEvidenceId: uuidV5(canonicalizeJson(body), UUID_NAMESPACE_URL),
    ...body,
  };
  const path = resolve(output);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${canonicalizeJson(evidence)}\n`, { flag: "wx" });
  return evidence;
}

async function main() {
  const evidence = await recordBuilderSession({
    request: required(option("request"), "--request"),
    discovery: required(option("discovery"), "--discovery"),
    output: required(option("output"), "--output"),
    recordedAt: required(option("recorded-at"), "--recorded-at"),
    surface: option("surface", "CODEX_CLI"),
  });
  process.stdout.write(
    `${JSON.stringify(
      {
        status: "BUILDER_SESSION_RECORDED",
        surface: evidence.surface,
        freshSession: evidence.freshSession,
        registryMcpTool: evidence.registryMcpTool,
        rawTranscriptStored: evidence.rawTranscriptStored,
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
