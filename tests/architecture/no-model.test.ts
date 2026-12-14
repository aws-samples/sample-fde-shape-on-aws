import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const SOURCE_ROOTS = [
  "packages/core/src",
  "packages/cli/src",
  "packages/mcp-server/src",
];

async function sourceFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) files.push(...(await sourceFiles(path)));
    if (entry.isFile() && entry.name.endsWith(".ts")) files.push(path);
  }
  return files;
}

describe("SHAPE product boundary", () => {
  it("contains no model invocation or direct Registry search implementation", async () => {
    const forbidden = [
      /\bInvokeModel\b/i,
      /bedrock-runtime/i,
      /\banthropic\b/i,
      /\bopenai\b/i,
      /\bSearchDiscoverableRegistryRecordsCommand\b/,
      /\.send\s*\(\s*new\s+SearchDiscoverableRegistryRecordsCommand\b/,
    ];
    for (const root of SOURCE_ROOTS) {
      for (const path of await sourceFiles(root)) {
        const source = await readFile(path, "utf8");
        for (const pattern of forbidden) {
          expect(source, `${path} contains ${pattern}`).not.toMatch(pattern);
        }
      }
    }
  });

  it("does not declare model SDKs in SHAPE runtime packages", async () => {
    for (const path of [
      "packages/core/package.json",
      "packages/cli/package.json",
      "packages/mcp-server/package.json",
    ]) {
      const manifest = JSON.parse(await readFile(path, "utf8")) as {
        dependencies?: Record<string, string>;
      };
      const dependencies = Object.keys(manifest.dependencies ?? {});
      expect(dependencies).not.toContain("@aws-sdk/client-bedrock-runtime");
      expect(dependencies).not.toContain("@anthropic-ai/sdk");
      expect(dependencies).not.toContain("openai");
    }
  });
});
