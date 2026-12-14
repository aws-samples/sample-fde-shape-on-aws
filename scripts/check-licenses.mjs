import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { format, resolveConfig } from "prettier";
import {
  requiresLicenseReview,
  selectDistributedLicense,
} from "./lib/license-selection.mjs";
import { verifyCdkBundleRemediation } from "./lib/cdk-bundle-remediation.mjs";

const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const cdkRemediation = await verifyCdkBundleRemediation();
const javascript = Object.entries(lock.packages ?? {})
  .filter(([path, value]) => path.includes("node_modules/") && !value.link)
  .map(([path, value]) => ({
    ecosystem: "npm",
    name: value.name ?? path.split("node_modules/").at(-1),
    version: value.version,
    location: path,
    license: value.license ?? "UNKNOWN",
    bundled: value.inBundle === true,
  }))
  .map((entry) => {
    if (entry.license !== "UNKNOWN") return entry;
    const path = ["LICENSE", "LICENSE.md", "LICENSE.txt", "license"]
      .map((name) => join(entry.location, name))
      .find(existsSync);
    if (!path) return entry;
    const bytes = readFileSync(path);
    const text = bytes.toString("utf8");
    const license = /^\s*Apache License\s+Version 2\.0,/m.test(text)
      ? "Apache-2.0"
      : /^MIT License/m.test(text) &&
          text.includes("Permission is hereby granted, free of charge")
        ? "MIT"
        : "UNKNOWN";
    return {
      ...entry,
      license,
      licenseEvidence: {
        source: "DISTRIBUTED_LICENSE_FILE",
        path,
        digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
      },
    };
  })
  .map((entry) => selectDistributedLicense(entry))
  .map((entry) =>
    entry.location === cdkRemediation.location
      ? {
          ...entry,
          installedVersion: cdkRemediation.installedVersion,
          installedTreeDigest: cdkRemediation.installedTreeDigest,
          originalBundleVersion: entry.version,
        }
      : entry,
  );
const python = spawnSync(
  "uv",
  [
    "run",
    "--locked",
    "python",
    "-c",
    [
      "import importlib.metadata as m, json",
      "def record(d):",
      "    p = d.metadata",
      "    declared = p.get('License-Expression') or p.get('License') or ''",
      "    classifiers = [x for x in p.get_all('Classifier', []) if x.startswith('License ::')]",
      "    license = declared.strip() if len(declared) < 200 else '; '.join(classifiers)",
      "    return {'ecosystem': 'pypi', 'name': p.get('Name'), 'version': d.version, 'license': license or '; '.join(classifiers) or 'UNKNOWN', 'licenseFiles': p.get_all('License-File', [])}",
      "print(json.dumps(sorted([record(d) for d in m.distributions()], key=lambda x: x['name'].lower())))",
    ].join("\n"),
  ],
  {
    env: { ...process.env, UV_CACHE_DIR: ".uv-cache" },
    encoding: "utf8",
    timeout: 120000,
  },
);
if (python.status !== 0) {
  console.error(
    "Python license metadata is unavailable; license qualification is incomplete.",
  );
  process.exit(1);
}
const dependencies = [...javascript, ...JSON.parse(python.stdout)].sort(
  (a, b) =>
    `${a.ecosystem}/${a.name}/${a.version}/${a.location ?? ""}`.localeCompare(
      `${b.ecosystem}/${b.name}/${b.version}/${b.location ?? ""}`,
    ),
);
const findings = dependencies.filter((entry) =>
  requiresLicenseReview(
    entry.licenseSelection?.selectedLicense ?? entry.license,
  ),
);
const inventory = {
  schemaVersion: "shape.dependency-license-inventory.v1",
  sources: ["package-lock.json", "locked Python environment package metadata"],
  legalApprovalClaimed: false,
  installedRemediations: [cdkRemediation],
  scope:
    "Locked metadata and the explicitly verified installed CDK matcher replacement; review distributor notices for code bundled inside upstream artifacts separately.",
  dependencies,
  reviewRequired: findings,
};
if (process.argv.includes("--report")) {
  const reportPath = "docs/dependency-license-inventory.json";
  writeFileSync(
    reportPath,
    await format(JSON.stringify(inventory, null, 2), {
      ...(await resolveConfig(reportPath)),
      filepath: reportPath,
    }),
  );
}
console.log(
  JSON.stringify(
    {
      javascriptPackages: javascript.length,
      pythonPackages: dependencies.length - javascript.length,
      legalApprovalClaimed: false,
      selections: dependencies.filter((entry) => entry.licenseSelection),
      reviewRequired: findings,
    },
    null,
    2,
  ),
);
process.exitCode = findings.length ? 1 : 0;
