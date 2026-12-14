import { spawnSync } from "node:child_process";
import { trackedTextFiles } from "./tracked-files.mjs";

const result = spawnSync("node_modules/.bin/secretlint", trackedTextFiles(), {
  stdio: "inherit",
});
process.exit(result.status ?? 1);
