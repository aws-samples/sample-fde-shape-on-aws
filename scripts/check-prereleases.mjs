import { readFileSync } from "node:fs";

const lockfile = JSON.parse(readFileSync("package-lock.json", "utf8"));
// Rolldown's optional WASM fallback pins these betas. Supported Node/macOS/Linux
// qualification uses native bindings, not this fallback. Never override its ABI.
const allowed = new Map([
  ["node_modules/@emnapi/core", "2.0.0-beta.2"],
  ["node_modules/@emnapi/runtime", "2.0.0-beta.2"],
]);
const observed = new Map();

for (const [path, metadata] of Object.entries(lockfile.packages ?? {})) {
  const version = metadata.version;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+-/.test(version)) {
    continue;
  }
  observed.set(path, version);
}

const failures = [];
for (const [path, version] of observed) {
  if (allowed.get(path) !== version) {
    failures.push(`unexpected prerelease: ${path}@${version}`);
  } else if (
    lockfile.packages[path]?.dev !== true ||
    lockfile.packages[path]?.optional !== true
  ) {
    failures.push(
      `reviewed prerelease is no longer development-only and optional: ${path}`,
    );
  }
}
for (const [path, version] of allowed) {
  if (observed.get(path) !== version) {
    failures.push(
      `expected reviewed prerelease is missing or changed: ${path}@${version}`,
    );
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
