#!/usr/bin/env node
import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
async function auditPythonProject(project, locked = true) {
  const exported = await execute(
    "uv",
    [
      "export",
      ...(locked ? ["--locked"] : []),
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
      unavailable: `Could not export ${locked ? "locked" : "resolved"} requirements`,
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

const sapSampleManifest = "assets/p2p/mcp-sap-odata-p2p/package.json";
const blueprintSampleManifest =
  "assets/p2p/harness-blueprint-p2p-exception-resolution/template/app/P2PExceptionAgent/pyproject.toml";

async function auditSapSample(project) {
  const resolved = await execute(
    "npm",
    [
      "install",
      "--package-lock-only",
      "--include=dev",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ],
    false,
    project,
  );
  if (resolved.code !== 0)
    return {
      code: 1,
      unavailable: "SAP sample dependencies could not resolve",
    };
  return execute("npm", ["audit", "--include=dev", "--json"], true, project);
}

async function auditSampleDependencies() {
  // The sample manifests are installed independently of the root lockfiles.
  // Resolve each in a disposable directory just as a fresh installation would.
  const root = await mkdtemp(join(tmpdir(), "shape-sample-audit-"));
  const sap = join(root, "sap");
  const blueprint = join(root, "blueprint");
  try {
    await mkdir(sap);
    await mkdir(blueprint);
    await copyFile(sapSampleManifest, join(sap, "package.json"));
    await copyFile(blueprintSampleManifest, join(blueprint, "pyproject.toml"));
    return await Promise.all([
      auditSapSample(sap),
      auditPythonProject(blueprint, false),
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const fixtureRoot = resolve("infra/customer-fixture/repository");
const [node, fixtureNode, python, nativePython, gatewayPython, samples] =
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
    auditSampleDependencies(),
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
  ).filter(
    (entry) =>
      !cdkRemediation || !matchesRemediatedCdkFinding(entry, cdkRemediation),
  );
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
    ...(cdkRemediation && {
      remediation: cdkRemediation,
      scope:
        "Original npm audit results retained. Only the exact CDK matcher finding is resolved by verified installed replacement bytes; no advisory is waived.",
    }),
    unresolvedFindings: unresolvedNodeFindings.map((entry) => ({
      name: entry.name,
      severity: entry.severity,
      locations: entry.nodes,
    })),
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
function pythonFindingsFor(audit) {
  return (audit.data?.dependencies ?? [])
    .filter((entry) => entry.vulns?.length)
    .map((entry) => ({
      name: entry.name,
      version: entry.version,
      vulnerabilities: entry.vulns.map((vulnerability) => ({
        id: vulnerability.id,
        fixVersions: vulnerability.fix_versions,
      })),
    }));
}
const [sapAudit, blueprintAudit] = samples;
const sapReport = nodeAuditReport(sapAudit);
const blueprintDependencies = blueprintAudit.data?.dependencies;
const blueprintAvailable =
  !blueprintAudit.unavailable &&
  Array.isArray(blueprintDependencies) &&
  blueprintDependencies.every((entry) => Array.isArray(entry.vulns));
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
    findings: pythonFindingsFor(nativePython),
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
  sapSample: { manifest: sapSampleManifest, ...sapReport },
  blueprintSample: {
    manifest: blueprintSampleManifest,
    available: blueprintAvailable,
    unavailable: blueprintAudit.unavailable,
    findings: pythonFindingsFor(blueprintAudit),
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
  gatewayPython.code === 0 &&
  sapReport.available &&
  sapReport.unresolvedFindings.length === 0 &&
  blueprintAvailable &&
  blueprintAudit.code === 0
    ? 0
    : 1;
