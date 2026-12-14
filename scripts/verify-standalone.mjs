import { spawnSync } from "node:child_process";

const result = spawnSync(
  process.execPath,
  [
    "node_modules/typescript/bin/tsc",
    "-b",
    "packages/core",
    "packages/cli",
    "packages/mcp-server",
    "--pretty",
    "false",
  ],
  { stdio: "inherit" },
);
process.exit(result.status ?? 1);
