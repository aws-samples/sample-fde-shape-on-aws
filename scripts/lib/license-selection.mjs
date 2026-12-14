import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const caseLicenseDigest =
  "sha256:7173c5947f65ee39fd058f362cd05197b3cbf4cfeb9c7c67f80e75521b7183dd";

export function requiresLicenseReview(license) {
  return (
    license === "UNKNOWN" ||
    /(^|[^A-Za-z])(?:A|L)?GPL(?=$|[^A-Za-z]|v[23])|General Public License/i.test(
      license,
    )
  );
}

// This is a selection of the offered MIT branch, not a legal-approval waiver.
// Do not generalize it to GPL-only packages, AND expressions or changed terms.
export function selectDistributedLicense(entry, root = process.cwd()) {
  if (
    entry.ecosystem !== "npm" ||
    entry.name !== "case" ||
    entry.version !== "1.6.3" ||
    entry.location !== "node_modules/aws-cdk-lib/node_modules/case" ||
    entry.license !== "(MIT OR GPL-3.0-or-later)"
  )
    return entry;
  const source = `${entry.location}/LICENSE`;
  const notice = "licenses/third-party/case-1.6.3-MIT.txt";
  const digest = (path) =>
    `sha256:${createHash("sha256")
      .update(readFileSync(join(root, path)))
      .digest("hex")}`;
  if (
    digest(source) !== caseLicenseDigest ||
    digest(notice) !== caseLicenseDigest
  )
    throw new Error(
      "The reviewed case MIT terms or retained notice changed; license review is required.",
    );
  return {
    ...entry,
    licenseSelection: {
      selectedLicense: "MIT",
      declaredExpression: entry.license,
      source,
      notice,
      digest: caseLicenseDigest,
      legalApprovalClaimed: false,
    },
  };
}
