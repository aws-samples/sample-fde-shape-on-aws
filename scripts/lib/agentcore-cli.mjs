import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export const AGENTCORE_CLI_VERSION = "1.0.3";
const packageRoot = fileURLToPath(
  new URL("../../node_modules/@aws/agentcore/", import.meta.url),
);
const entrypoint = `${packageRoot}dist/index.js`;

export async function verifyAgentCoreVersion() {
  const installed = JSON.parse(
    await readFile(`${packageRoot}package.json`, "utf8"),
  );
  if (installed.version !== AGENTCORE_CLI_VERSION)
    throw new Error(
      "Unsupported AgentCore CLI. Run the locked repository install.",
    );
}

export function agentCoreEnvironment(
  environment = process.env,
  profile,
  region,
) {
  return {
    ...Object.fromEntries(
      Object.entries(environment).filter(
        ([name]) =>
          !name.toLowerCase().startsWith("npm_") && name !== "INIT_CWD",
      ),
    ),
    ...(profile ? { AWS_PROFILE: profile } : {}),
    ...(region ? { AWS_REGION: region, AWS_DEFAULT_REGION: region } : {}),
  };
}

export function runAgentCore(args, options = {}) {
  const result = spawnSync(process.execPath, [entrypoint, ...args], {
    cwd: options.cwd,
    env: options.env ?? agentCoreEnvironment(),
    encoding: "utf8",
    timeout: options.timeoutMs ?? 120000,
    maxBuffer: 20 * 1024 * 1024,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    timedOut: result.error?.code === "ETIMEDOUT",
  };
}

export async function migrateAgentCoreProject(projectRoot, options = {}) {
  await verifyAgentCoreVersion();
  const result = runAgentCore(
    [
      "migrate",
      "--yes",
      "--json",
      ...(options.target ? ["--target", options.target] : []),
    ],
    {
      cwd: projectRoot,
      env: agentCoreEnvironment(process.env, options.profile, options.region),
    },
  );
  if (result.status !== 0)
    throw new Error(
      "Pinned AgentCore project migration failed. Inspect the customer-local CLI log; do not change the version field manually.",
    );
  const config = JSON.parse(
    await readFile(`${projectRoot}/agentcore/agentcore.json`, "utf8"),
  );
  if (config.version !== 2)
    throw new Error(
      "Migration did not produce the qualified version-2 project format.",
    );
  return {
    projectFormatVersion: config.version,
    cliVersion: AGENTCORE_CLI_VERSION,
  };
}
