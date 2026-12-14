#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  matchesRemediatedCdkFinding,
  verifyCdkBundleRemediation,
} from "./lib/cdk-bundle-remediation.mjs";

function execute(command, args, json = true, cwd) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      env: { ...process.env, UV_CACHE_DIR: ".uv-cache" },
      timeout: 180000,
      cwd,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (bytes) => {
      stdout += bytes;
    });
    child.stderr.on("data", (bytes) => {
      stderr += bytes;
    });
    child.on("error", (error) => resolve({ code: 1, unavailable: error.code }));
    child.on("close", (code) => {
      try {
        resolve({
          code,
          data: json ? JSON.parse(stdout) : stdout,
          diagnostic: stderr.length
            ? "Audit returned diagnostics; inspect the local tool output."
            : undefined,
        });
      } catch {
        resolve({ code: 1, unavailable: "No parseable audit result" });
      }
    });
  });
}
async function auditPythonProject(project) {
  const exported = await execute(
    "uv",
    [
      "export",
      "--locked",
      "--project",
      project,
      "--no-dev",
      "--no-emit-project",
      "--no-hashes",
    ],
    false,
  );
  if (exported.code !== 0)
    return {
      code: 1,
      unavailable: "Locked requirements could not export",
    };
  if (
    !exported.data
      .split("\n")
      .some((line) => line.trim() && !line.trim().startsWith("#"))
  )
    return { code: 0, data: { dependencies: [] } };
  const root = await mkdtemp(join(tmpdir(), "shape-native-audit-"));
  try {
    const path = join(root, "requirements.txt");
    await writeFile(path, exported.data, { flag: "wx", mode: 0o600 });
    return await execute("uv", [
      "run",
      "--locked",
      "pip-audit",
      "--no-deps",
      "--disable-pip",
      "--requirement",
      path,
      "--format=json",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const fixtureRoot = resolve("infra/customer-fixture/repository");
const [node, fixtureNode, python, nativePython, gatewayPython] =
  await Promise.all([
    execute("npm", ["audit", "--json"]),
    execute("npm", ["audit", "--json"], true, fixtureRoot),
    execute("uv", ["run", "--locked", "pip-audit", "--format=json"]),
    auditPythonProject(
      "reference/p2p/runtime-overlay/evaluations/p2p/agentcore",
    ),
    auditPythonProject(
      "reference/p2p/runtime-overlay/integrations/sap-odata-p2p",
    ),
  ]);
function nodeAuditReport(audit, cdkRemediation) {
  const nodeFindings = Object.values(audit.data?.vulnerabilities ?? {}).map(
    (entry) => ({
      name: entry.name,
      severity: entry.severity,
      locations: entry.nodes,
      fixAvailable: entry.fixAvailable,
      advisories: entry.via
        .filter((via) => typeof via === "object")
        .map((via) => ({
          title: via.title,
          url: via.url,
          range: via.range,
          severity: via.severity,
        })),
    }),
  );
  const unresolvedNodeFindings = Object.values(
    audit.data?.vulnerabilities ?? {},
  ).filter((entry) => !matchesRemediatedCdkFinding(entry, cdkRemediation));
  const nodeAvailable =
    !audit.unavailable &&
    !audit.data?.error &&
    typeof audit.data?.vulnerabilities === "object" &&
    audit.data?.metadata?.vulnerabilities?.total ===
      Object.keys(audit.data?.vulnerabilities ?? {}).length &&
    [0, 1].includes(audit.code);
  return {
    available: nodeAvailable,
    unavailable:
      audit.unavailable ??
      (typeof audit.data?.vulnerabilities === "object"
        ? undefined
        : "No npm audit findings object"),
    findings: nodeFindings,
    remediation: cdkRemediation,
    unresolvedFindings: unresolvedNodeFindings.map((entry) => ({
      name: entry.name,
      severity: entry.severity,
      locations: entry.nodes,
    })),
    scope:
      "Original npm audit results retained. Only the exact CDK matcher finding is resolved by verified installed replacement bytes; no advisory is waived.",
  };
}
async function verifiedRemediation(root) {
  try {
    return await verifyCdkBundleRemediation(root);
  } catch {
    // A skipped install hook, changed bytes or new upstream pin is not a waiver.
    return { status: "FAILED_INSTALLED_BYTE_VERIFICATION" };
  }
}
const rootNodeReport = nodeAuditReport(
  node,
  await verifiedRemediation(process.cwd()),
);
const fixtureNodeReport = nodeAuditReport(
  fixtureNode,
  await verifiedRemediation(fixtureRoot),
);
const pythonFindings = (python.data?.dependencies ?? [])
  .filter((entry) => entry.vulns.length)
  .map((entry) => ({
    name: entry.name,
    version: entry.version,
    vulnerabilities: [
      ...new Map(
        entry.vulns.map((vulnerability) => [
          vulnerability.id,
          { id: vulnerability.id, fixVersions: vulnerability.fix_versions },
        ]),
      ).values(),
    ],
  }));
const nativeFindings = (nativePython.data?.dependencies ?? [])
  .filter((entry) => entry.vulns.length)
  .map((entry) => ({
    name: entry.name,
    version: entry.version,
    vulnerabilities: entry.vulns.map((vulnerability) => ({
      id: vulnerability.id,
      fixVersions: vulnerability.fix_versions,
    })),
  }));
const report = {
  lockfiles: [
    "package-lock.json",
    "infra/customer-fixture/repository/package-lock.json",
    "uv.lock",
    "reference/p2p/runtime-overlay/evaluations/p2p/agentcore/uv.lock",
    "reference/p2p/runtime-overlay/integrations/sap-odata-p2p/uv.lock",
  ],
  node: rootNodeReport,
  customerFixtureNode: fixtureNodeReport,
  python: {
    available: !python.unavailable && Array.isArray(python.data?.dependencies),
    unavailable:
      python.unavailable ??
      (Array.isArray(python.data?.dependencies)
        ? undefined
        : "No Python audit dependency list"),
    findings: pythonFindings,
  },
  nativeEvaluatorPython: {
    available:
      !nativePython.unavailable &&
      Array.isArray(nativePython.data?.dependencies),
    unavailable:
      nativePython.unavailable ??
      (Array.isArray(nativePython.data?.dependencies)
        ? undefined
        : "No native Python audit dependency list"),
    findings: nativeFindings,
  },
  gatewayPython: {
    available:
      !gatewayPython.unavailable &&
      Array.isArray(gatewayPython.data?.dependencies),
    unavailable: gatewayPython.unavailable,
    findings: (gatewayPython.data?.dependencies ?? []).filter(
      (entry) => entry.vulns.length,
    ),
    scope:
      "The read-only Gateway adapter currently has no third-party dependencies.",
  },
};
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
process.exitCode =
  [rootNodeReport, fixtureNodeReport].every(
    (entry) =>
      entry.available &&
      entry.unresolvedFindings.length === 0 &&
      entry.remediation.status === "VERIFIED_INSTALLED_REPLACEMENT",
  ) &&
  python.code === 0 &&
  nativePython.code === 0 &&
  gatewayPython.code === 0
    ? 0
    : 1;
