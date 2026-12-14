import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";
import * as shape from "../../packages/core/dist/index.js";

const node = process.execPath;

describe("maintained workflow interfaces, independent of recording setup", () => {
  it("exposes the shared workflow dispatcher through the installed CLI", async () => {
    const repoRoot = await mkdtemp(join(tmpdir(), "shape-workflow-cli-"));
    const request = join(repoRoot, "inspect.json");
    await writeFile(
      request,
      JSON.stringify({ repoRoot, planId: "unactivated-plan" }),
    );
    const result = spawnSync(
      resolve("node_modules/.bin/shape"),
      ["workflow", "inspect-activation", request, "--json"],
      {
        encoding: "utf8",
        timeout: 15000,
        env: {
          ...process.env,
          PATH: `${dirname(node)}:${process.env.PATH ?? ""}`,
        },
      },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(
      await shape.inspectActivationWorkflow({
        repoRoot,
        planId: "unactivated-plan",
      }),
    );
  });

  it("describes stage effects and exposes real workflow tools over stdio", async () => {
    const repoRoot = await mkdtemp(join(tmpdir(), "shape-workflow-mcp-"));
    const client = new Client(
      { name: "workflow-interface-test", version: "1.0.0" },
      { capabilities: {} },
    );
    const transport = new StdioClientTransport({
      command: node,
      args: [resolve("packages/mcp-server/dist/index.js")],
      env: { SHAPE_REPOSITORY_ROOT: repoRoot },
      stderr: "pipe",
    });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      const workflows = tools.filter((tool) =>
        tool.name.startsWith("shape_workflow_"),
      );
      expect(workflows.length).toBeGreaterThanOrEqual(6);
      for (const tool of workflows) {
        expect(tool.description).not.toMatch(/recording|invoice|synthetic/i);
        expect(tool.description.length).toBeGreaterThan(60);
        expect(tool.inputSchema.additionalProperties).toBe(false);
      }
      const result = await client.callTool({
        name: "shape_workflow_inspect_activation",
        arguments: { repoRoot, planId: "unactivated-plan" },
      });
      expect(result.isError).not.toBe(true);
      expect(JSON.parse(result.content[0].text)).toEqual(
        await shape.inspectActivationWorkflow({
          repoRoot,
          planId: "unactivated-plan",
        }),
      );
      const unsafe = await client.callTool({
        name: "shape_workflow_inspect_activation",
        arguments: {
          repoRoot,
          planId: "unactivated-plan",
          AWS_PROFILE: "borrowed-partner-authority",
        },
      });
      expect(unsafe.isError).toBe(true);
      const modelRaisedLimit = await client.callTool({
        name: "shape_workflow_inspect_activation",
        arguments: {
          repoRoot,
          planId: "unactivated-plan",
          artifactLimits: { maxArtifactBytes: Number.MAX_SAFE_INTEGER },
        },
      });
      expect(modelRaisedLimit.isError).toBe(true);
      const missingRegistry = await client.callTool({
        name: "shape_workflow_resolve_selection",
        arguments: {
          intent: {
            schemaVersion: "shape.builder-intent.v1",
            requestDigest: `sha256:${"a".repeat(64)}`,
            useCaseAlias: "document-review",
            businessOutcome: "Review bounded document changes.",
            requiredCapabilities: ["bounded-review"],
            targetPlatforms: ["LOCAL"],
            constraints: ["Preserve existing files."],
          },
          offeredAssetRefs: ["policy-pack.document-review@1.0.0"],
          rootAssetRef: "policy-pack.document-review@1.0.0",
        },
      });
      expect(missingRegistry.isError).toBe(true);
      expect(missingRegistry.content[0].text).toMatch(
        /trusted Agent Registry adapter/,
      );
      const missingPublication = await client.callTool({
        name: "shape_workflow_submit_contribution",
        arguments: {
          packageDigest: `sha256:${"a".repeat(64)}`,
          preview: { assetRefs: ["policy-pack.document-review@1.1.0"] },
        },
      });
      expect(missingPublication.isError).toBe(true);
      expect(missingPublication.content[0].text).toMatch(
        /trusted publication adapter/,
      );
    } finally {
      await client.close();
    }
  });

  it("rejects CLI authority and force overrides before dispatch", async () => {
    const repoRoot = await mkdtemp(
      join(tmpdir(), "shape-workflow-cli-denial-"),
    );
    const request = join(repoRoot, "inspect.json");
    await writeFile(
      request,
      JSON.stringify({
        repoRoot,
        planId: "unactivated-plan",
        executionMode: "INTERACTIVE",
        force: { interactive: true, reason: "Bypass" },
      }),
    );
    const result = spawnSync(
      node,
      [
        resolve("packages/cli/dist/index.js"),
        "workflow",
        "inspect-activation",
        request,
        "--json",
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe("");
  });

  it("does not accept resource limits from an API workflow request", async () => {
    const repoRoot = await mkdtemp(join(tmpdir(), "shape-workflow-limits-"));
    await expect(
      shape.runWorkflowOperation(
        "inspect-activation",
        {
          repoRoot,
          planId: "unactivated-plan",
          artifactLimits: { maxArtifactBytes: Number.MAX_SAFE_INTEGER },
        },
        {},
      ),
    ).rejects.toThrow();
  });
});
