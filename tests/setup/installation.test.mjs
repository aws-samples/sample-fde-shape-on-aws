import { spawnSync } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const commit = "a".repeat(40);
async function fixture() {
  const prefix = await realpath(
    await mkdtemp(join(tmpdir(), "shape-install-test-")),
  );
  const stage = join(prefix, ".install-synthetic");
  for (const path of [
    "releases",
    "bin",
    ".install-synthetic/bin",
    ".install-synthetic/source/packages/cli/dist",
    ".install-synthetic/source/scripts",
  ])
    await mkdir(join(prefix, path), { recursive: true, mode: 0o700 });
  await symlink(process.execPath, join(stage, "bin/node"));
  await writeFile(
    join(stage, "source/packages/cli/dist/index.js"),
    "process.exit(0);\n",
  );
  await writeFile(
    join(stage, "source/scripts/shape-launcher.sh"),
    await readFile("scripts/shape-launcher.sh"),
  );
  const release = join(prefix, "releases", commit);
  return {
    prefix,
    stage,
    release,
    run: (source = stage) =>
      spawnSync(
        process.execPath,
        [
          resolve("scripts/finalize-installation.mjs"),
          source,
          release,
          prefix,
          commit,
        ],
        { encoding: "utf8" },
      ),
  };
}
describe("installation activation and recovery", () => {
  it("activates only a checked release and can safely reselect the same immutable release", async () => {
    const f = await fixture();
    expect(f.run().status).toBe(0);
    expect(await readlink(join(f.prefix, "current"))).toBe(f.release);
    expect((await lstat(join(f.prefix, "bin/shape"))).mode & 0o777).toBe(0o700);
    const metadata = JSON.parse(
      await readFile(join(f.release, "source/.shape-installation.json")),
    );
    expect(metadata.sourceCommit).toBe(commit);
    expect(metadata.runtime.node).toBe(join(f.release, "bin/node"));
    expect(f.run(f.release).status).toBe(0);
  });
  it("preserves the previous active release on failed command checks and refuses a foreign launcher", async () => {
    const f = await fixture();
    await symlink("/synthetic/previous-release", join(f.prefix, "current"));
    await writeFile(
      join(f.stage, "source/packages/cli/dist/index.js"),
      "process.exit(1);\n",
    );
    expect(f.run().status).not.toBe(0);
    expect(await readlink(join(f.prefix, "current"))).toBe(
      "/synthetic/previous-release",
    );
    await writeFile(
      join(f.stage, "source/packages/cli/dist/index.js"),
      "process.exit(0);\n",
    );
    await writeFile(join(f.prefix, "bin/shape"), "foreign launcher");
    expect(f.run().status).not.toBe(0);
    expect(await readFile(join(f.prefix, "bin/shape"), "utf8")).toBe(
      "foreign launcher",
    );
    expect(await readlink(join(f.prefix, "current"))).toBe(
      "/synthetic/previous-release",
    );
  });
  it("rejects unsafe install roots before fetching source or preparing runtimes", async () => {
    const f = await fixture();
    await chmod(f.prefix, 0o777);
    const result = spawnSync(
      "sh",
      [
        "install-shape.sh",
        "--source",
        "aws-samples",
        "--version",
        commit,
        "--prefix",
        f.prefix,
      ],
      { encoding: "utf8" },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("not writable by other users");
    expect(result.stderr).not.toContain("Preparing exact");
    await chmod(f.prefix, 0o700);
  });
});

// Exercise the actual shell installer with synthetic acquisition/build tools.
// Real runtime downloads, builds and activation are qualified separately.
async function prerequisiteFixture({
  cached = false,
  fetchFails = false,
} = {}) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "shape-prerequisite-test-")),
  );
  const repository = join(root, "source");
  const tools = join(root, "tools");
  const prefix = join(root, "installation");
  for (const directory of [
    join(repository, "packages/cli/src"),
    join(repository, "scripts"),
    join(prefix, "cache/uv"),
    tools,
  ])
    await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(
    join(repository, "packages/cli/src/setup.ts"),
    "// fixture\n",
  );
  await writeFile(join(repository, "package-lock.json"), "{}\n");
  await writeFile(
    join(repository, "scripts/finalize-installation.mjs"),
    "process.exit(0);\n",
  );
  const git = (...args) => {
    const result = spawnSync("git", ["-C", repository, ...args], {
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
  };
  git("init", "-q");
  git("add", ".");
  git(
    "-c",
    "user.name=Installer Test",
    "-c",
    "user.email=installer@example.invalid",
    "commit",
    "-qm",
    "Synthetic prerequisite fixture",
  );
  await writeFile(
    join(tools, "npm"),
    `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
if (process.argv[2] === "install") {
  const target = path.join(process.argv[4], "node_modules/npm/bin");
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(process.argv[1], path.join(target, "npm-cli.js"));
}
`,
    { mode: 0o700 },
  );
  const proxyLog = join(root, "proxy-calls.jsonl");
  await writeFile(
    join(tools, "uvx"),
    `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.SHAPE_TEST_PROXY_LOG, JSON.stringify({
  args, pythonDownloads: process.env.UV_PYTHON_DOWNLOADS
}) + "\\n");
const cache = path.join(process.env.UV_CACHE_DIR, "synthetic-proxy-ready");
if (args.includes("--offline")) {
  process.exit(fs.existsSync(cache) ? 0 : 1);
}
if (process.env.SHAPE_TEST_FETCH_FAILS === "yes") process.exit(2);
fs.writeFileSync(cache, "synthetic cached proxy");
`,
    { mode: 0o700 },
  );
  await writeFile(join(tools, "uv"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  if (cached)
    await writeFile(
      join(prefix, "cache/uv/synthetic-proxy-ready"),
      "synthetic cached proxy",
    );
  return {
    run: (...args) =>
      spawnSync(
        "sh",
        [
          resolve("install-shape.sh"),
          "--source",
          "checkout",
          "--repository",
          repository,
          "--prefix",
          prefix,
          "--node",
          process.execPath,
          ...args,
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${tools}:${process.env.PATH}`,
            SHAPE_TEST_PROXY_LOG: proxyLog,
            SHAPE_TEST_FETCH_FAILS: fetchFails ? "yes" : "no",
          },
          timeout: 15000,
        },
      ),
    calls: async () =>
      (await readFile(proxyLog, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}

describe("installer prerequisite consent", () => {
  it("reuses an offline proxy cache without unnecessary runtime-download consent", async () => {
    const f = await prerequisiteFixture({ cached: true });
    const result = f.run();
    expect(result.status, result.stderr).toBe(0);
    const calls = await f.calls();
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.args).toContain("--offline");
      expect(call.args).toContain("3.12");
      expect(call.pythonDownloads).toBe("never");
    }
    const readme = await readFile("README.md", "utf8");
    const notice = readme
      .split("\n")
      .find((line) => line.startsWith("> This is sample code"));
    expect(notice).toBeDefined();
    expect(result.stderr.trimEnd().split("\n").at(-1)).toBe(notice.slice(2));
    expect(result.stderr).not.toContain("downloads require");
  });
  it("refuses an uncached proxy download without explicit noninteractive consent", async () => {
    const f = await prerequisiteFixture();
    const result = f.run();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("--allow-runtime-install");
    const calls = await f.calls();
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toContain("--offline");
    expect(calls[0].pythonDownloads).toBe("never");
  });
  it("downloads only after consent and then verifies the pinned offline proxy", async () => {
    const f = await prerequisiteFixture();
    const result = f.run("--allow-runtime-install");
    expect(result.status, result.stderr).toBe(0);
    const calls = await f.calls();
    expect(calls).toHaveLength(3);
    expect(calls[0].args).toContain("--offline");
    expect(calls[1].args).not.toContain("--offline");
    expect(calls[2].args).toContain("--offline");
    for (const call of calls) {
      expect(call.args).toContain("mcp-proxy-for-aws-cli==1.8.0");
      expect(call.args).toContain("3.12");
    }
  });
  it("fails closed when an approved prerequisite fetch fails", async () => {
    const f = await prerequisiteFixture({ fetchFails: true });
    const result = f.run("--allow-runtime-install");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      "Official Registry proxy preparation failed",
    );
    expect(result.stderr).toContain(
      "previous active installation was not replaced",
    );
  });
});
