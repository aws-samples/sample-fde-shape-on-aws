import {
  chmod,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rename,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  loadConnection,
  mcpConfiguration,
  resolveConnection,
  sanitizedEnvironment,
  saveConnection,
  validateConnection,
} from "../../integrations/setup/config.mjs";
import { connection } from "./fixtures.mjs";

async function fixture() {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "shape-setup-config-")),
  );
  const workspace = join(root, "project with spaces");
  await mkdir(workspace);
  return {
    root,
    workspace,
    home: join(root, "private"),
    config: connection(workspace),
  };
}
describe("private workspace-bound connections", () => {
  it("accepts only finite operator-owned artifact limits", async () => {
    const { config } = await fixture();
    expect(
      validateConnection({ ...config, artifactLimits: { maxFiles: 2000 } })
        .artifactLimits.maxFiles,
    ).toBe(2000);
    for (const artifactLimits of [
      null,
      [],
      { maxFiles: 0 },
      { maxFiles: "2000" },
      { maxFiles: Infinity },
      { unlimited: true },
    ])
      expect(() => validateConnection({ ...config, artifactLimits })).toThrow();
  });
  it("persists only settings in an owned private file outside the repository", async () => {
    const { config, home, workspace } = await fixture();
    const path = await saveConnection(config, { home });
    expect((await lstat(path)).mode & 0o777).toBe(0o600);
    expect((await lstat(join(home, "connections"))).mode & 0o777).toBe(0o700);
    expect(await loadConnection(path)).toEqual(config);
    expect(await resolveConnection({ workspace, home })).toEqual({
      config,
      path,
    });
    expect(await readFile(path, "utf8")).not.toMatch(
      /accessKeyId|secretAccessKey|sessionToken/,
    );
    await expect(
      saveConnection(config, { home: join(workspace, ".private") }),
    ).rejects.toThrow("outside");
  });
  it("preserves existing settings unless replacement is explicitly selected", async () => {
    const { config, home } = await fixture();
    const path = await saveConnection(config, { home });
    await expect(
      saveConnection({ ...config, catalogProfile: "different" }, { home }),
    ).rejects.toThrow("already exists");
    expect(await loadConnection(path)).toEqual(config);
    await saveConnection(
      { ...config, catalogProfile: "different" },
      { home, replace: true },
    );
    expect((await loadConnection(path)).catalogProfile).toBe("different");
  });
  it("does not borrow a parent, default, or last-used connection", async () => {
    const { config, home, workspace } = await fixture();
    await saveConnection(config, { home });
    const child = join(workspace, "another-project");
    await mkdir(child);
    await expect(resolveConnection({ workspace: child, home })).rejects.toThrow(
      "No connection",
    );
    await expect(
      resolveConnection({
        workspace: child,
        home,
        connection: "customer-aaaaaaaaaaaa",
      }),
    ).rejects.toThrow();
  });
  it("does not let a moved, unrelated workspace break day-two use of another connection", async () => {
    const { config, home, workspace, root } = await fixture();
    await saveConnection(config, { home });
    await rename(workspace, join(root, "old-project-moved"));
    const next = join(root, "next-project");
    await mkdir(next);
    const nextConfig = { ...config, repositoryRoot: next };
    await saveConnection(nextConfig, { home });
    expect((await resolveConnection({ workspace: next, home })).config).toEqual(
      nextConfig,
    );
  });
  it("requires an explicit choice when both modes are bound to the same directory", async () => {
    const { config, home, workspace } = await fixture();
    const path = await saveConnection(config, { home });
    await saveConnection({ ...config, mode: "partner" }, { home });
    await expect(resolveConnection({ workspace, home })).rejects.toThrow(
      "Multiple",
    );
    expect(
      (await resolveConnection({ workspace, home, connection: path })).config
        .mode,
    ).toBe("customer");
  });
  it("rejects world-readable settings, symlinks, and unknown or credential fields", async () => {
    const { config, home, root } = await fixture();
    const path = await saveConnection(config, { home });
    await chmod(path, 0o644);
    await expect(loadConnection(path)).rejects.toThrow("0600");
    await chmod(path, 0o600);
    const link = join(root, "linked.json");
    await symlink(path, link);
    await expect(loadConnection(link)).rejects.toThrow();
    for (const patch of [
      { unexpected: true },
      { secretAccessKey: "synthetic-not-a-real-secret" },
      { registryId: "../outside" },
      { catalogProfile: "--borrow-default" },
      { expectedAccount: "unknown" },
      { artifactPrefix: "artifacts/../private/" },
      { artifactProfile: "different-reader" },
      { artifactReaderExternalId: "" },
    ])
      expect(() => validateConnection({ ...config, ...patch })).toThrow();
    await writeFile(path, "{broken", { mode: 0o600 });
    await expect(loadConnection(path)).rejects.toThrow();
  });
  it("never installs customer publication authority or unscoped partner roles", async () => {
    const { config } = await fixture();
    for (const patch of [
      { capabilities: ["browse", "submit"], publisherProfile: "publisher" },
      { curatorRoleArn: "arn:aws:iam::111111111111:role/Curator" },
      { portfolioPath: "/outside/portfolio.json" },
      { starterPortfolio: "p2p" },
    ])
      expect(() => validateConnection({ ...config, ...patch })).toThrow();
    expect(() =>
      validateConnection({
        ...config,
        mode: "partner",
        capabilities: ["browse", "submit", "curate"],
        publisherProfile: "same",
        curatorProfile: "same",
      }),
    ).toThrow("separate");
  });
  it("binds the release-owned starter portfolio only when explicitly selected by a partner", async () => {
    const { config } = await fixture();
    expect(
      validateConnection({
        ...config,
        mode: "partner",
        starterPortfolio: "p2p",
      }).starterPortfolio,
    ).toBe("p2p");
    expect(() =>
      validateConnection({
        ...config,
        mode: "partner",
        starterPortfolio: "../arbitrary",
      }),
    ).toThrow("fixed");
  });
  it("generates both actual MCP definitions with explicit identities, safe argument arrays and pinned proxy", async () => {
    const { config } = await fixture();
    const runtime = {
      node: "/installed/node",
      uvx: "/installed/uvx",
      root: "/installed/shape with spaces",
      uvCache: "/private/cache",
    };
    for (const format of ["mcp", "kiro", "claude"]) {
      const { mcpServers } = mcpConfiguration(
        config,
        "/private/connection.json",
        runtime,
        format,
      );
      expect(Object.keys(mcpServers)).toEqual(["shape", "agent-registry"]);
      expect(mcpServers.shape.args).toEqual([
        "/installed/shape with spaces/integrations/setup/mcp.mjs",
      ]);
      expect(mcpServers["agent-registry"].args).toContain(
        "mcp-proxy-for-aws-cli==1.8.0",
      );
      expect(mcpServers["agent-registry"].args).toContain(
        config.catalogProfile,
      );
      expect(mcpServers["agent-registry"].args).toContain("--offline");
      expect(mcpServers.shape.env).toEqual({
        SHAPE_WORKFLOW_CONFIG: "/private/connection.json",
      });
    }
    expect(() =>
      mcpConfiguration(config, "/private/config", { ...runtime, uvx: "uvx" }),
    ).toThrow("absolute");
    expect(() =>
      mcpConfiguration(config, "/private/config", runtime, "unknown"),
    ).toThrow("formats");
  });
  it("removes ambient credentials and endpoint overrides from diagnostic subprocesses", () => {
    const cleaned = sanitizedEnvironment({
      PATH: "/approved/bin",
      AWS_PROFILE: "wrong",
      AWS_ACCESS_KEY_ID: "synthetic-key",
      AWS_SECRET_ACCESS_KEY: "synthetic-secret",
      AWS_ENDPOINT_URL: "https://unapproved.example",
      AWS_CONFIG_FILE: "/private/approved-aws-config",
    });
    expect(cleaned.AWS_ACCESS_KEY_ID).toBeUndefined();
    expect(cleaned.AWS_ENDPOINT_URL).toBeUndefined();
    expect(cleaned.AWS_PROFILE).toBeUndefined();
    expect(cleaned.AWS_CONFIG_FILE).toBe("/private/approved-aws-config");
  });
});
