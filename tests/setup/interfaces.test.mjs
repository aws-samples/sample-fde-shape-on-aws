import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it, vi } from "vitest";
import { saveConnection } from "../../integrations/setup/config.mjs";
import { doctor } from "../../integrations/setup/diagnostics.mjs";
import { connection } from "./fixtures.mjs";
import { trackedTextFiles } from "../../scripts/tracked-files.mjs";

describe("configured MCP and CLI surfaces", () => {
  it("starts the actual configured SHAPE MCP without recording files and keeps inspection scoped", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "shape-configured-mcp-")),
    );
    const project = join(root, "customer project");
    await mkdir(project);
    await writeFile(join(project, "README.md"), "# Synthetic project\n");
    const config = connection(project);
    const path = await saveConnection(config, { home: join(root, "private") });
    const client = new Client(
      { name: "configured-installation-test", version: "1.0.0" },
      { capabilities: {} },
    );
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [resolve("integrations/setup/mcp.mjs")],
      env: { SHAPE_WORKFLOW_CONFIG: path },
      stderr: "pipe",
    });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      expect(
        tools.some((tool) => tool.name === "shape_workflow_prepare_activation"),
      ).toBe(true);
      expect(tools.some((tool) => tool.name === "shape_inspect_customer")).toBe(
        true,
      );
      const context = await client.readResource({
        uri: "shape://connection/contributions",
      });
      expect(JSON.parse(context.contents[0].text)).toMatchObject({
        mode: "customer",
        capabilities: ["browse"],
        packages: [],
      });
      const result = await client.callTool({
        name: "shape_workflow_inspect_activation",
        arguments: { repoRoot: project, planId: "not-activated" },
      });
      expect(result.isError).not.toBe(true);
      const denied = await client.callTool({
        name: "shape_workflow_inspect_activation",
        arguments: { repoRoot: root, planId: "outside" },
      });
      expect(denied.isError).toBe(true);
      const publication = await client.callTool({
        name: "shape_workflow_submit_contribution",
        arguments: { packageDigest: `sha256:${"a".repeat(64)}`, preview: {} },
      });
      expect(publication.isError).toBe(true);
      expect(publication.content[0].text).toContain("no publisher");
    } finally {
      await client.close();
      await transport.close();
    }
  });
  it.each([
    { command: "configure", args: ["configure", "--help"] },
    { command: "doctor", args: ["doctor", "--help"] },
    { command: "samples install", args: ["samples", "install", "--help"] },
  ])("lists $command help without an approval bypass", ({ args }) => {
    const cli = resolve("packages/cli/dist/index.js");
    const result = spawnSync(process.execPath, [cli, ...args], {
      encoding: "utf8",
      timeout: 5_000,
    });
    expect(result.status, result.error?.message ?? result.stderr).toBe(0);
    expect(result.stdout).not.toContain("--yes");
  });

  it("rejects an unknown sample before entering the publication flow", () => {
    const cli = resolve("packages/cli/dist/index.js");
    const wrong = spawnSync(
      process.execPath,
      [cli, "samples", "install", "unknown"],
      { encoding: "utf8", timeout: 5_000 },
    );
    expect(wrong.status).toBe(1);
    expect(wrong.stderr).toContain("procure-to-pay");
  });
  it("rejects conflicting connection sources before loading either trusted adapter", async () => {
    const directory = await realpath(
      await mkdtemp(join(tmpdir(), "shape-cli-connection-")),
    );
    const request = join(directory, "request.json");
    await writeFile(
      request,
      JSON.stringify({ repoRoot: directory, planId: "synthetic" }),
    );
    const result = spawnSync(
      process.execPath,
      [
        resolve("packages/cli/dist/index.js"),
        "workflow",
        "inspect-activation",
        request,
        "--connection",
        "/private/missing.json",
        "--adapter-module",
        "/private/uninstalled.mjs",
      ],
      { encoding: "utf8" },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Choose --connection OR --adapter-module");
    expect(result.stderr).not.toContain("ENOENT");
  });
  it("reports failed and untested diagnostics without leaking credential-process stderr", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "shape-doctor-fixture-")),
    );
    await mkdir(join(root, "packages/mcp-server/dist"), { recursive: true });
    await writeFile(
      join(root, "packages/mcp-server/dist/index.js"),
      "// synthetic",
    );
    const uvx = join(root, "uvx");
    await writeFile(uvx, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    await chmod(uvx, 0o700);
    const registry = vi.fn(async () => {});
    const result = await doctor(
      connection(root),
      { root, uvx },
      {
        identity: async () => {
          throw new Error("synthetic private credential output");
        },
        registry,
        artifact: async () => {},
      },
    );
    expect(registry).not.toHaveBeenCalled();
    expect(result.readyForClientVerification).toBe(false);
    expect(JSON.stringify(result)).not.toContain("private credential output");
    expect(
      result.checks.some(
        (check) =>
          check.name === "Native execution" && check.status === "NOT RUN",
      ),
    ).toBe(true);
    expect(result.awsResourceChanges).toBe(false);
  });
  it("has no unconditional publication approval or new network listener in the installer", async () => {
    const installer = await readFile("install-shape.sh", "utf8");
    expect(trackedTextFiles()).toContain("install-shape.sh");
    expect(trackedTextFiles()).toContain("scripts/shape-launcher.sh");
    expect(installer).toContain("checksum mismatch");
    expect(installer).toContain("--version must be a complete 40-character");
    expect(installer).not.toMatch(/sudo |curl[^\n]*\|\s*(?:sh|bash)|rm -rf/);
    expect(spawnSync("sh", ["-n", "install-shape.sh"]).status).toBe(0);
    const help = spawnSync("sh", ["install-shape.sh", "--help"], {
      encoding: "utf8",
    });
    expect(help.status).toBe(0);
    const invalid = spawnSync(
      "sh",
      ["install-shape.sh", "--source", "aws-samples", "--version", "main"],
      { encoding: "utf8" },
    );
    expect(invalid.status).not.toBe(0);
    expect(invalid.stderr).toContain("40-character");
  });
});
