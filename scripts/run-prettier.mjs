import { spawnSync } from "node:child_process";
import { prettierFiles } from "./tracked-files.mjs";

const mode = process.argv[2] === "--write" ? "--write" : "--check";
const result = spawnSync(
  "node_modules/.bin/prettier",
  [mode, ...prettierFiles()],
  { stdio: "inherit" },
);
process.exit(result.status ?? 1);
