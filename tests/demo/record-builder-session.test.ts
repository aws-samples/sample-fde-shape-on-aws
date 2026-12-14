import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { sha256Bytes } from "../../packages/core/dist/index.js";
import { recordBuilderSession } from "../../scripts/record-builder-session.mjs";

describe("builder session evidence", () => {
  it("links a plain-language request to sanitized coding-agent discovery", async () => {
    const root = await mkdtemp(join(tmpdir(), "shape-builder-session-"));
    const request = join(root, "request.txt");
    const discovery = join(root, "discovery.json");
    const output = join(root, "session.json");
    const requestBytes = Buffer.from("Find approved reusable P2P assets.\n");
    await writeFile(request, requestBytes);
    await writeFile(
      discovery,
      `${JSON.stringify({
        schemaVersion: "shape.builder-discovery.v1",
        discoveryId: "discovery-id",
        requestDigest: sha256Bytes(requestBytes),
        registryTool: "search_discoverable_registry_records",
        rawPromptStored: false,
        rawRegistryResponseStored: false,
      })}\n`,
    );

    const result = await recordBuilderSession({
      request,
      discovery,
      output,
      recordedAt: "2026-09-28T20:01:00Z",
    });

    expect(result).toMatchObject({
      schemaVersion: "shape.builder-session.v1",
      surface: "CODEX_CLI",
      freshSession: true,
      requestDigest: sha256Bytes(requestBytes),
      registryMcpTool: "search_discoverable_registry_records",
      shapeVerificationTool: "shape_verify_registry_candidates",
      humanSelectionDeferred: true,
      operatorAttested: true,
      independentTranscriptVerification: false,
      rawPromptStored: false,
      rawTranscriptStored: false,
      rawRegistryResponseStored: false,
      customerIdentifiersIncluded: false,
      liveResourceCoordinatesIncluded: false,
    });
    expect(JSON.parse(await readFile(output, "utf8"))).toEqual(result);
  });

  it("rejects discovery that is not bound to the exact request bytes", async () => {
    const root = await mkdtemp(join(tmpdir(), "shape-builder-session-"));
    const request = join(root, "request.txt");
    const discovery = join(root, "discovery.json");
    await writeFile(request, "request one\n");
    await writeFile(
      discovery,
      `${JSON.stringify({
        schemaVersion: "shape.builder-discovery.v1",
        discoveryId: "discovery-id",
        requestDigest: sha256Bytes("request two\n"),
        registryTool: "search_discoverable_registry_records",
        rawPromptStored: false,
        rawRegistryResponseStored: false,
      })}\n`,
    );

    await expect(
      recordBuilderSession({
        request,
        discovery,
        output: join(root, "session.json"),
        recordedAt: "2026-09-28T20:01:00Z",
      }),
    ).rejects.toThrow(/do not match/);
  });
});
