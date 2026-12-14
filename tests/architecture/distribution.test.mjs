import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const guideFiles = [
  "README.md",
  "docs/README.md",
  "docs/INSTALLATION.md",
  "docs/ADVANCED-INSTALLATION.md",
  "docs/COMMAND-REFERENCE.md",
  "docs/AWS-ARCHITECTURE.md",
  "docs/DATA-FLOWS.md",
  "docs/ASSET-ANATOMY.md",
  "docs/images/README.md",
  "docs/PARTNER-SETUP.md",
  "docs/CUSTOMER-SETUP.md",
  "docs/CROSS-ACCOUNT-ACCESS.md",
  "docs/SAMPLE-USAGE.md",
  "docs/WORKFLOWS.md",
  "docs/KNOWN-LIMITATIONS.md",
  "docs/PARTNER-ADOPTION.md",
  "docs/CUSTOMER-TRUST-BOUNDARY.md",
  "docs/RELEASE-READINESS.md",
  "docs/AWS-QUALIFICATION.md",
  "docs/NATIVE-REFERENCE.md",
  "docs/DEPENDENCY-REMEDIATION.md",
  "demo/README.md",
];

function trackedFiles() {
  const result = spawnSync("git", ["ls-files", "-z"], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.split("\0").filter(Boolean);
}

describe("public source and reusable package boundaries", () => {
  it("keeps private state, credentials and personal recording tools out of tracked source", () => {
    const forbidden =
      /(^|\/)(?:\.shape|\.aws|\.kiro|\.claude|\.env(?:\..*)?|SESSION\.md)(\/|$)|\.(?:pem|key)$|(?:coding-agent-recording|live-recording|recording-state|customer-source-credentials|customer-registry-proxy|prepare-cli-opening)|^scripts\/demo-|^reference\/demo\//i;
    expect(trackedFiles().filter((path) => forbidden.test(path))).toEqual([]);
  });

  it("does not expose recording entry points from the shipped package", async () => {
    const manifest = JSON.parse(await readFile("package.json", "utf8"));
    expect(
      Object.keys(manifest.scripts).filter((name) => name.startsWith("demo:")),
    ).toEqual([]);
  });

  it("ignores local state and credential material even when created later", () => {
    const result = spawnSync("git", ["check-ignore", "--no-index", "--stdin"], {
      input:
        ".shape/private.json\n.aws/config\n.kiro/agents/agent.json\n.claude/settings.json\n.env\n.env.local\nprivate.pem\nprivate.key\n",
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim().split("\n")).toHaveLength(8);
  });

  it("packs only built code in each private workspace package", async () => {
    const cache = await mkdtemp(resolve(tmpdir(), "shape-pack-check-"));
    try {
      for (const name of ["core", "cli", "mcp-server"]) {
        const manifest = JSON.parse(
          await readFile(`packages/${name}/package.json`, "utf8"),
        );
        expect(manifest.private).toBe(true);
        expect(manifest.files).toEqual(["dist"]);
        const result = spawnSync(
          "npm",
          [
            "pack",
            "--dry-run",
            "--json",
            "--ignore-scripts",
            "--cache",
            cache,
            "--offline",
          ],
          { cwd: resolve(`packages/${name}`), encoding: "utf8" },
        );
        expect(result.status, result.stderr).toBe(0);
        const [{ files }] = JSON.parse(result.stdout);
        expect(files.some(({ path }) => path.endsWith("index.js"))).toBe(true);
        expect(
          files.filter(
            ({ path }) =>
              path !== "package.json" &&
              path !== "README.md" &&
              !path.startsWith("dist/") &&
              !/^licen[cs]e/i.test(path),
          ),
        ).toEqual([]);
      }
    } finally {
      await rm(cache, { recursive: true, force: true });
    }
  }, 15000);

  it("ships only a short walkthrough and placeholder configurations in demo", async () => {
    expect((await readdir("demo")).sort()).toEqual([
      "README.md",
      "customer-workflows.example.json",
      "mcp.customer.example.json",
      "mcp.partner.example.json",
    ]);
    for (const side of ["customer", "partner"]) {
      const config = JSON.parse(
        await readFile(`demo/mcp.${side}.example.json`, "utf8"),
      );
      expect(Object.keys(config.mcpServers).sort()).toEqual([
        "agent-registry",
        "shape",
      ]);
      expect(config.mcpServers["agent-registry"].command).toBe("uvx");
      expect(config.mcpServers["agent-registry"].args).toContain(
        "https://agent-registry.AWS_REGION.api.aws/registry/PARTNER_REGISTRY_ID/mcp",
      );
      expect(config.mcpServers["agent-registry"].args).toContain(
        "mcp-proxy-for-aws-cli==1.8.0",
      );
      const source = JSON.stringify(config);
      expect(source).not.toMatch(
        /\.shape|recording|kiro|\/(?:Users|home)\/|ASIA|AKIA/,
      );
      expect(source).not.toMatch(
        /AWS_(?:ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN)/,
      );
    }
    const workflow = JSON.parse(
      await readFile("demo/customer-workflows.example.json", "utf8"),
    );
    expect(workflow.catalogProfile).toBe("CUSTOMER_CATALOG_READER_PROFILE");
    expect(workflow.registryId).toBe("PARTNER_REGISTRY_ID");
    expect(workflow.artifactReaderRoleArn).toContain("PARTNER_ACCOUNT_ID");
  });

  it("keeps guide links resolvable and embedded JSON syntactically valid", async () => {
    const files = new Set(trackedFiles());
    for (const file of guideFiles) {
      const source = await readFile(file, "utf8");
      for (const match of source.matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = match[1];
        if (/^(?:https?:|#)/.test(target)) continue;
        const path = resolve(dirname(file), target.split("#")[0]);
        expect(
          files.has(path.slice(`${resolve(".")}/`.length)),
          `${file}: ${target}`,
        ).toBe(true);
      }
      for (const match of source.matchAll(/```json\n([\s\S]*?)\n```/g))
        expect(
          () => JSON.parse(match[1]),
          `${file}: invalid JSON`,
        ).not.toThrow();
    }
  });

  it("ships self-contained editable AWS diagrams with accessible labels", async () => {
    for (const name of [
      "shape-aws-architecture",
      "shape-publish-curate-flow",
      "shape-discover-activate-flow",
    ]) {
      const source = await readFile(`docs/images/${name}.svg`, "utf8");
      expect(source).toContain('xmlns="http://www.w3.org/2000/svg"');
      expect(source).toContain(
        'role="img" aria-labelledby="title description"',
      );
      expect(source).toMatch(/<title id="title">[^<]+<\/title>/);
      expect(source).toMatch(/<desc id="description">[^<]+<\/desc>/);
      expect(source).toContain("<text ");
      expect(source).toContain("<g id=");
      expect(source).toContain('id="aws-s3"');
      expect(source).toContain('id="aws-ai-category"');
      expect(source).not.toMatch(
        /<(?:image|script|foreignObject)\b|data:image|AWS_ICON_SYMBOLS|\bon[a-z]+\s*=/i,
      );
      const ids = [...source.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => id);
      expect(new Set(ids).size, `${name}: duplicate SVG IDs`).toBe(ids.length);
      for (const [, href] of source.matchAll(/\b(?:xlink:)?href="([^"]+)"/g)) {
        expect(href, `${name}: external resource`).toMatch(/^#/);
        expect(ids, `${name}: missing symbol ${href}`).toContain(href.slice(1));
      }
      for (const [, id] of source.matchAll(/url\(#([^)]+)\)/g))
        expect(ids, `${name}: missing marker or clip path ${id}`).toContain(id);
    }
    const architecture = await readFile("docs/AWS-ARCHITECTURE.md", "utf8");
    expect(architecture).toContain("images/shape-aws-architecture.svg");
    expect(architecture).not.toContain("```mermaid");
    const flows = await readFile("docs/DATA-FLOWS.md", "utf8");
    expect(flows).toContain("images/shape-publish-curate-flow.svg");
    expect(flows).toContain("images/shape-discover-activate-flow.svg");
  });

  it("documents every built-in asset kind without implying automatic steering loading", async () => {
    const schema = JSON.parse(
      await readFile("contracts/shape.asset.v1.json", "utf8"),
    );
    const source = await readFile("docs/ASSET-ANATOMY.md", "utf8");
    for (const kind of schema.properties.kind.oneOf[0].enum)
      expect(source, `Missing supported kind: ${kind}`).toContain(
        `\`${kind}\``,
      );
    expect(source).toContain("com.partner.document-rule");
    expect(source).toContain("no standalone `AGENT` record starter");
    expect(source).toContain("not automatic installation");
    const architecture = await readFile(
      "docs/images/shape-aws-architecture.svg",
      "utf8",
    );
    expect(architecture).toContain('id="partner-code-repository"');
    expect(architecture).toContain("Code repository · development source");
  });
});
