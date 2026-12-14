#!/usr/bin/env node
import { spawn } from "node:child_process";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRegistryLegacyStdioBoundary } from "./stdio-compatibility.mjs";

// The official CLI distribution pins its complete tested dependency tree.
export const registryProxyDistribution = "mcp-proxy-for-aws-cli";
export const registryProxyVersion = "1.8.0";

/** Host configuration only. This creates no roles, policies or AWS profiles. */
export function registryProxyLaunch(inherited = process.env) {
  const profile = inherited.SHAPE_REGISTRY_PROFILE;
  const registryId = inherited.SHAPE_REGISTRY_ID;
  const region = inherited.AWS_REGION;
  if (
    typeof profile !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.@/-]{0,127}$/.test(profile) ||
    typeof registryId !== "string" ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(registryId) ||
    typeof region !== "string" ||
    !/^[a-z]{2}(?:-[a-z0-9]+)+-\d$/.test(region) ||
    (inherited.AWS_CONFIG_FILE && !isAbsolute(inherited.AWS_CONFIG_FILE))
  )
    throw new Error(
      "Registry MCP requires an explicit agreed reader profile, Registry ID, region and absolute configured AWS config path.",
    );
  const env = {
    ...inherited,
    AWS_PROFILE: profile,
    AWS_REGION: region,
    AWS_DEFAULT_REGION: region,
    UV_CACHE_DIR:
      inherited.UV_CACHE_DIR ??
      resolve(dirname(fileURLToPath(import.meta.url)), "../../.uv-cache"),
  };
  for (const key of [
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_DEFAULT_PROFILE",
    "AWS_MCP_PROXY_PROFILES",
  ])
    delete env[key];
  return {
    command: "uvx",
    args: [
      "--offline",
      "--from",
      `${registryProxyDistribution}==${registryProxyVersion}`,
      "mcp-proxy-for-aws",
      `https://agent-registry.${region}.api.aws/registry/${encodeURIComponent(registryId)}/mcp`,
      "--service",
      "agent-registry",
      "--profile",
      profile,
      "--region",
      region,
      "--disable-telemetry",
      "--tool-timeout",
      "120",
    ],
    env,
  };
}

function main() {
  const launch = registryProxyLaunch();
  const child = spawn(launch.command, launch.args, {
    env: launch.env,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const boundary = createRegistryLegacyStdioBoundary((bytes) =>
    process.stdout.write(bytes),
  );
  process.stdin.pipe(boundary).pipe(child.stdin);
  child.stdout.pipe(process.stdout);
  child.on("error", () => {
    console.error("The pinned Registry MCP proxy could not start.");
    process.stdin.pause();
    process.exitCode = 1;
  });
  child.on("exit", (code) => {
    process.stdin.unpipe(boundary);
    process.stdin.pause();
    process.exitCode = code ?? 1;
  });
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => child.kill(signal));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  try {
    main();
  } catch {
    console.error(
      "Registry MCP configuration is unavailable; no unnamed profile or unsigned fallback.",
    );
    process.exitCode = 1;
  }
