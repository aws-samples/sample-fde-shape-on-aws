import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runAgentCore, verifyAgentCoreVersion } from "./lib/agentcore-cli.mjs";
import { materializeP2PAgentCoreProject } from "./materialize-p2p-agentcore-project.mjs";

const commands = [
  ["create"],
  ["build"],
  ["deploy"],
  ["invoke"],
  ["eval"],
  ["migrate"],
  ["traces"],
  ["export", "harness"],
];

function run(command, extraArguments = []) {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !name.toLowerCase().startsWith("npm_") && name !== "INIT_CWD",
    ),
  );
  const result = runAgentCore([...command, ...extraArguments], {
    env: environment,
  });
  if (result.status !== 0) {
    console.error(
      `agentcore ${[...command, ...extraArguments].join(" ")} failed`,
    );
    console.error(result.stdout);
    console.error(result.stderr);
    process.exit(1);
  }
}

await verifyAgentCoreVersion();
for (const command of commands) {
  run(command, ["--help"]);
}

const temporaryRoot = mkdtempSync(join(tmpdir(), "shape-agentcore-"));
const projectRoot = join(temporaryRoot, "P2PExceptionResolution");
try {
  const created = runAgentCore(
    [
      "create",
      "--name",
      "P2PExceptionResolution",
      "--template",
      "empty",
      "--skip-install",
      "--skip-git",
      "--json",
    ],
    { cwd: temporaryRoot },
  );
  if (created.status !== 0)
    throw new Error(
      `Fresh v1 scaffold failed: ${created.stdout}\n${created.stderr}`,
    );
  const registered = runAgentCore(
    [
      "add",
      "runtime",
      "--name",
      "P2PExceptionAgent",
      "--language",
      "python",
      "--protocol",
      "HTTP",
      "--json",
    ],
    { cwd: projectRoot },
  );
  if (registered.status !== 0)
    throw new Error(
      `Fresh v1 runtime registration failed: ${registered.stdout}\n${registered.stderr}`,
    );
  cpSync(
    resolve(
      "assets/p2p/harness-blueprint-p2p-exception-resolution/template/app",
    ),
    join(projectRoot, "app"),
    { recursive: true },
  );
  const config = JSON.parse(
    readFileSync(join(projectRoot, "agentcore/agentcore.json"), "utf8"),
  );
  if (config.version !== 2)
    throw new Error("The pinned CLI did not generate a version-2 project.");
  if (process.argv.includes("--build")) {
    const installed = spawnSync("npm", ["install", "--ignore-scripts"], {
      cwd: join(projectRoot, "agentcore/cdk"),
      encoding: "utf8",
      timeout: 180000,
    });
    if (installed.status !== 0)
      throw new Error("Generated CDK dependencies could not install.");
    const built = runAgentCore(["build", "--json"], {
      cwd: projectRoot,
      timeoutMs: 180000,
    });
    if (built.status !== 0)
      throw new Error(
        `Fresh v1 reference build failed: ${built.stdout}\n${built.stderr}`,
      );
    const customerRoot = join(temporaryRoot, "managed-customer");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(customerRoot);
    for (const [source, target] of [
      ["skill-invoice-exception-triage", "skills/invoice-exception-triage"],
      ["mcp-sap-odata-p2p", "integrations/sap-odata-p2p"],
      ["evaluation-pack-invoice-exception-v1", "evaluations/p2p"],
    ])
      cpSync(resolve("assets/p2p", source), join(customerRoot, target), {
        recursive: true,
      });
    const scaffold = runAgentCore(
      [
        "create",
        "--name",
        "ShapeP2P",
        "--template",
        "empty",
        "--skip-install",
        "--skip-git",
        "--json",
      ],
      { cwd: customerRoot },
    );
    if (scaffold.status !== 0)
      throw new Error("Managed reference scaffold failed.");
    const managed = await materializeP2PAgentCoreProject({
      customerRepository: customerRoot,
      projectDirectory: "ShapeP2P",
    });
    const managedInstall = spawnSync("npm", ["install", "--ignore-scripts"], {
      cwd: join(managed.projectRoot, "agentcore/cdk"),
      encoding: "utf8",
      timeout: 180000,
    });
    if (managedInstall.status !== 0)
      throw new Error("Managed project CDK dependency install failed.");
    const managedBuild = runAgentCore(["build", "--json"], {
      cwd: managed.projectRoot,
      timeoutMs: 180000,
    });
    if (managedBuild.status !== 0)
      throw new Error(
        `Managed P2P v1 build failed: ${managedBuild.stdout}\n${managedBuild.stderr}`,
      );
    console.log(
      "Both fresh v1 reference projects built without deploying AWS resources.",
    );
  }
} finally {
  rmSync(temporaryRoot, { recursive: true, force: true });
}
