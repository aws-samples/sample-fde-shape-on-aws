import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { Sha256 } from "@smithy/core/checksum";
import { SignatureV4 } from "@smithy/signature-v4";
import {
  canonicalizeJson,
  parseRegistryDescription,
} from "../../packages/core/dist/index.js";

function parseMcpResponse(contentType, body) {
  if (!contentType.includes("text/event-stream")) return JSON.parse(body);
  const messages = body
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  if (messages.length === 0)
    throw new Error("Registry MCP returned an empty event stream.");
  return messages.at(-1);
}

function visitResponse(value, accept) {
  if (typeof value === "string") {
    const text = value.trim();
    if (text.startsWith("{") || text.startsWith("[")) {
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        // Descriptions can be ordinary text that looks like JSON.
        return;
      }
      visitResponse(parsed, accept);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => visitResponse(item, accept));
    return;
  }
  if (value !== null && typeof value === "object") {
    if (accept(value)) return;
    Object.values(value).forEach((item) => visitResponse(item, accept));
  }
}

/** Parse the real Registry response; no local catalog or response cache is consulted. */
export function registryRecordsFoundInMcpResponse(response) {
  const records = new Map();
  visitResponse(response, (value) => {
    const recordBoundary =
      typeof value.recordId === "string" &&
      typeof value.name === "string" &&
      typeof value.recordType === "string" &&
      typeof value.recordVersion === "string";
    if (!recordBoundary) return false;
    // Descriptor contents can include examples or decision history. They are
    // never a substitute for the approval status of their containing record.
    if (
      value.status !== "APPROVED" ||
      value.descriptors === null ||
      typeof value.descriptors !== "object" ||
      Array.isArray(value.descriptors)
    )
      return true;
    const ref = `${value.name}@${value.recordVersion}`;
    const previous = records.get(ref);
    if (previous && canonicalizeJson(previous) !== canonicalizeJson(value))
      throw new Error(
        "Registry MCP returned conflicting duplicate approved records.",
      );
    records.set(ref, value);
    return true;
  });
  return [...records.values()].sort(
    (left, right) =>
      left.name.localeCompare(right.name) ||
      left.recordVersion.localeCompare(right.recordVersion),
  );
}

export function catalogRecordsFoundInMcpResponse(response) {
  const records = new Map();
  visitResponse(response, (value) => {
    if (typeof value.name !== "string" || !value.name.startsWith("shape."))
      return false;
    const entry = {
      name: value.name,
      ...(typeof value.recordVersion === "string"
        ? { recordVersion: value.recordVersion }
        : {}),
    };
    records.set(`${entry.name}@${entry.recordVersion ?? ""}`, entry);
    return true;
  });
  return [...records.values()].sort(
    (left, right) =>
      left.name.localeCompare(right.name) ||
      (left.recordVersion ?? "").localeCompare(right.recordVersion ?? ""),
  );
}

/** A signed client call to Agent Registry's search tool, not a SHAPE search implementation. */
export async function searchRegistryMcp(
  { region, registryId, credentials, query },
  dependencies = {},
) {
  if (typeof query !== "string" || !query.trim() || query.length > 256)
    throw new Error(
      "Registry MCP searchQuery must contain 1 to 256 characters.",
    );
  return callRegistryMcp(
    { region, registryId, credentials },
    "search_discoverable_registry_records",
    { searchQuery: query },
    dependencies,
  );
}

/** Refresh an exact selection using approved Registry summaries and the full record. */
export async function lookupRegistryMcp(
  { name, version, ...connection },
  dependencies = {},
) {
  const seenTokens = new Set();
  let nextToken;
  do {
    const { result } = await callRegistryMcp(
      connection,
      "list_discoverable_registry_records",
      { maxResults: 100, ...(nextToken ? { nextToken } : {}) },
      dependencies,
    );
    const page =
      result.structuredContent ??
      JSON.parse(
        result.content?.find((entry) => entry.type === "text")?.text ?? "null",
      );
    if (!Array.isArray(page?.registryRecords))
      throw new Error(
        "Registry MCP returned an invalid list of approved records.",
      );
    const matches = page.registryRecords.filter(
      (record) =>
        record.name === name &&
        record.recordVersion === version &&
        record.status === "APPROVED",
    );
    if (matches.length > 1)
      throw new Error(
        "Registry MCP returned duplicate approved records for one exact version.",
      );
    if (matches.length === 1) {
      const { recordId } = matches[0];
      if (typeof recordId !== "string" || !recordId)
        throw new Error("Registry MCP omitted the exact approved record ID.");
      return callRegistryMcp(
        connection,
        "batch_get_discoverable_registry_record",
        { recordIds: [recordId] },
        dependencies,
      );
    }
    nextToken = page.nextToken;
    if (
      nextToken &&
      (typeof nextToken !== "string" || seenTokens.has(nextToken))
    )
      throw new Error(
        "Registry MCP returned invalid pagination for approved records.",
      );
    seenTokens.add(nextToken);
  } while (nextToken);
  return undefined;
}

async function callRegistryMcp(
  { region, registryId, credentials },
  name,
  args,
  dependencies,
) {
  if (
    typeof region !== "string" ||
    !/^[a-z]{2}(?:-[a-z]+)+-\d$/.test(region) ||
    typeof registryId !== "string" ||
    !registryId.trim()
  )
    throw new Error(
      "Registry MCP requires a configured Region and registry ID.",
    );
  const hostname = `agent-registry.${region}.api.aws`;
  const path = `/registry/${encodeURIComponent(registryId)}/mcp`;
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: "shape-registry-client",
    method: "tools/call",
    params: { name, arguments: args },
  });
  const signer =
    dependencies.signer ??
    new SignatureV4({
      credentials: credentials ?? defaultProvider(),
      region,
      service: "agent-registry",
      sha256: Sha256,
    });
  const signed = await signer.sign({
    method: "POST",
    protocol: "https:",
    hostname,
    path,
    query: {},
    headers: {
      host: hostname,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": "2025-11-25",
    },
    body,
  });
  const response = await (dependencies.fetch ?? fetch)(
    `https://${hostname}${path}`,
    {
      method: signed.method,
      headers: signed.headers,
      body: signed.body,
      signal: AbortSignal.timeout(dependencies.timeoutMs ?? 120000),
    },
  );
  if (!response.ok)
    throw new Error(
      `Registry MCP request failed with HTTP ${response.status}.`,
    );
  const parsed = parseMcpResponse(
    response.headers.get("content-type") ?? "",
    await response.text(),
  );
  if (
    parsed?.error !== undefined ||
    parsed?.result?.isError === true ||
    parsed?.isError === true ||
    parsed?.result === undefined
  )
    throw new Error(
      "Registry MCP returned a failed or incomplete tool response.",
    );
  return parsed;
}

export function exactArtifactReferenceFromMcpRecord(record) {
  if (record.recordType === "CUSTOM") {
    const data = record.descriptors?.custom?.data;
    if (typeof data !== "string")
      throw new Error("CUSTOM Registry record omitted its asset descriptor.");
    const asset = JSON.parse(data);
    if (asset.version !== record.recordVersion)
      throw new Error(
        "CUSTOM descriptor version differs from its Registry version.",
      );
  }
  if (typeof record.description !== "string")
    throw new Error(
      "Registry record omitted SHAPE immutable artifact metadata.",
    );
  const metadata = parseRegistryDescription(record.description);
  if (!metadata)
    throw new Error(
      "Registry record omitted SHAPE immutable artifact metadata.",
    );
  return metadata.artifact;
}
