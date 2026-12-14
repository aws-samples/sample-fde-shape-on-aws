import { spawn } from "node:child_process";

const [major, minor] = process.versions.node.split(".").map(Number);
if (![22, 24].includes(major) || (major === 22 && minor < 12))
  throw new Error(
    "Use supported Node 22.12+ or 24 before repository qualification.",
  );
const gates = [
  "format:check",
  "lint",
  "typecheck",
  "test",
  "test:python",
  "test:standalone",
  "smoke:agentcore",
  "check:licenses",
  "check:prereleases",
  "check:secrets",
  "scan:dependencies",
];
const results = [];
for (const gate of gates) {
  const status = await new Promise((resolve) => {
    const child = spawn("npm", ["run", gate], { stdio: "inherit" });
    child.on("error", () => resolve(1));
    child.on("close", (code) => resolve(code ?? 1));
  });
  results.push({ gate, status: status === 0 ? "PASS" : "FAIL" });
}
console.log(
  JSON.stringify(
    {
      schemaVersion: "shape.qualification.v1",
      nodeVersion: process.version,
      gates: results,
    },
    null,
    2,
  ),
);
process.exitCode = results.every((entry) => entry.status === "PASS") ? 0 : 1;
