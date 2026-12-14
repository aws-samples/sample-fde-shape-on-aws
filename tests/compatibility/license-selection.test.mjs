import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  requiresLicenseReview,
  selectDistributedLicense,
} from "../../scripts/lib/license-selection.mjs";

const entry = {
  ecosystem: "npm",
  name: "case",
  version: "1.6.3",
  location: "node_modules/aws-cdk-lib/node_modules/case",
  license: "(MIT OR GPL-3.0-or-later)",
};
const roots = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "shape-license-selection-test-"));
  roots.push(root);
  for (const path of [
    `${entry.location}/LICENSE`,
    "licenses/third-party/case-1.6.3-MIT.txt",
  ]) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await cp(path, join(root, path));
  }
  return root;
}
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

describe("explicit MIT option with retained exact terms", () => {
  it.each([
    "GPL",
    "GPL-3.0-or-later",
    "GPLv2",
    "LGPL-2.1-only",
    "LGPLv3",
    "AGPL-3.0-only",
    "GNU Affero General Public License",
    "GNU Lesser General Public License",
    "(MIT AND GPL-3.0-only)",
    "UNKNOWN",
  ])("requires review of %s without claiming legal approval", (license) => {
    expect(requiresLicenseReview(license)).toBe(true);
  });
  it.each(["MIT", "Apache-2.0", "BSD-3-Clause", "notGPL"])(
    "does not misclassify %s as a GPL-family license",
    (license) => {
      expect(requiresLicenseReview(license)).toBe(false);
    },
  );
  it("selects the offered MIT branch without claiming legal approval", async () => {
    const root = await fixture();
    const selected = selectDistributedLicense(entry, root);
    expect(selected.license).toBe(entry.license);
    expect(selected.licenseSelection.selectedLicense).toBe("MIT");
    expect(selected.licenseSelection.legalApprovalClaimed).toBe(false);
    expect(
      requiresLicenseReview(selected.licenseSelection.selectedLicense),
    ).toBe(false);
  });
  it.each([
    "GPL-3.0-or-later",
    "(MIT AND GPL-3.0-or-later)",
    "(Apache-2.0 OR GPL-3.0-or-later)",
    "UNKNOWN",
  ])("does not waive an unreviewed expression: %s", (license) => {
    const unreviewed = { ...entry, license };
    expect(selectDistributedLicense(unreviewed)).toEqual(unreviewed);
  });
  it("does not inherit the selection for changed versions or locations", () => {
    for (const changed of [
      { ...entry, version: "1.6.4" },
      { ...entry, location: "node_modules/different/case" },
      { ...entry, name: "different-package" },
    ])
      expect(selectDistributedLicense(changed)).toEqual(changed);
  });
  it.each([
    `${entry.location}/LICENSE`,
    "licenses/third-party/case-1.6.3-MIT.txt",
  ])("rejects changed distributed terms or notices: %s", async (path) => {
    const root = await fixture();
    await writeFile(join(root, path), "changed");
    expect(() => selectDistributedLicense(entry, root)).toThrow(
      "license review is required",
    );
  });
});
