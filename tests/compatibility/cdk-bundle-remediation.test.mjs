import { createRequire } from "node:module";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CDK_VERSION,
  MATCHER_VERSION,
  matchesRemediatedCdkFinding,
  repairCdkBundle,
  verifyCdkBundleRemediation,
} from "../../scripts/lib/cdk-bundle-remediation.mjs";

const roots = [];
const matcherLocation = "node_modules/aws-cdk-lib/node_modules/minimatch";
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "shape-cdk-remediation-test-"));
  roots.push(root);
  await mkdir(join(root, "node_modules/aws-cdk-lib"), { recursive: true });
  await cp("package-lock.json", join(root, "package-lock.json"));
  await writeFile(
    join(root, "node_modules/aws-cdk-lib/package.json"),
    JSON.stringify({ name: "aws-cdk-lib", version: CDK_VERSION }),
  );
  await cp("node_modules/minimatch", join(root, "node_modules/minimatch"), {
    recursive: true,
  });
  await cp("node_modules/minimatch", join(root, matcherLocation), {
    recursive: true,
  });
  return root;
}
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

describe("fixed CDK dependency bytes, not an audit waiver", () => {
  it("resolves the fixed matcher from the actual CDK namespace and keeps bounded matching", () => {
    const requireFromCdk = createRequire(
      resolve("node_modules/aws-cdk-lib/package.json"),
    );
    expect(requireFromCdk("minimatch/package.json").version).toBe(
      MATCHER_VERSION,
    );
    const { minimatch } = requireFromCdk("minimatch");
    expect(minimatch("assets/invoice/test.md", "assets/**/*.md")).toBe(true);
    expect(minimatch("private/invoice.json", "assets/**/*.md")).toBe(false);
    expect(() => minimatch("a", "+(a)".repeat(300))).toThrow(
      "pattern has too many extglobs",
    );
  });
  it("preserves literal escaping with the patched matcher", () => {
    const requireFromCdk = createRequire(
      resolve("node_modules/aws-cdk-lib/package.json"),
    );
    const { minimatch, escape } = requireFromCdk("minimatch");
    for (const literal of ["a*b", "[ab]", "a?b", "a{b,c}", "!name", "#name"])
      expect(minimatch(literal, escape(literal, { magicalBraces: true }))).toBe(
        true,
      );
    expect(minimatch("axb", escape("a*b"))).toBe(false);
  });
  it("verifies every installed file and is idempotent", async () => {
    const root = await fixture();
    const receipt = await verifyCdkBundleRemediation(root);
    expect(receipt.waiver).toBe(false);
    expect(await repairCdkBundle(root)).toEqual(receipt);
  });
  it("rejects tampered installed matcher bytes", async () => {
    const root = await fixture();
    await writeFile(join(root, matcherLocation, "injected.js"), "tampered");
    await expect(verifyCdkBundleRemediation(root)).rejects.toThrow(
      "exact approved fixed matcher",
    );
  });
  it("rejects tampered replacement source before replacing anything", async () => {
    const root = await fixture();
    const target = join(root, matcherLocation, "package.json");
    const before = await readFile(target);
    await writeFile(
      join(root, "node_modules/minimatch/injected.js"),
      "tampered",
    );
    await expect(repairCdkBundle(root)).rejects.toThrow(
      "replacement matcher bytes changed",
    );
    expect(await readFile(target)).toEqual(before);
  });
  it("fails closed when the CDK pin changes", async () => {
    const root = await fixture();
    await writeFile(
      join(root, "node_modules/aws-cdk-lib/package.json"),
      JSON.stringify({ name: "aws-cdk-lib", version: "2.239.0" }),
    );
    await expect(repairCdkBundle(root)).rejects.toThrow("pins changed");
  });
  it("does not overwrite an unqualified original matcher", async () => {
    const root = await fixture();
    const target = join(root, matcherLocation, "package.json");
    const changed = JSON.stringify({ name: "minimatch", version: "10.2.6" });
    await writeFile(target, changed);
    await expect(repairCdkBundle(root)).rejects.toThrow(
      "Unexpected original CDK matcher",
    );
    expect(await readFile(target, "utf8")).toBe(changed);
  });
  it("rejects a symlink instead of modifying an outside dependency", async () => {
    const root = await fixture();
    const target = join(root, matcherLocation);
    await rm(target, { recursive: true });
    await symlink(join(root, "node_modules/minimatch"), target, "dir");
    await expect(verifyCdkBundleRemediation(root)).rejects.toThrow(
      "not a symlink",
    );
  });
  it("resolves only the exact original finding and keeps new or changed findings blocking", async () => {
    const receipt = await verifyCdkBundleRemediation();
    const finding = {
      name: "minimatch",
      severity: "low",
      nodes: [matcherLocation],
      via: [
        {
          url: receipt.advisory,
          severity: "low",
          range: ">=11.0.6 <=11.0.9",
        },
      ],
    };
    expect(matchesRemediatedCdkFinding(finding, receipt)).toBe(true);
    for (const changed of [
      { ...finding, severity: "high" },
      { ...finding, nodes: ["node_modules/minimatch"] },
      { ...finding, nodes: [matcherLocation, "node_modules/minimatch"] },
      { ...finding, via: [...finding.via, { url: "different-advisory" }] },
      { ...finding, via: [] },
      { ...finding, via: [finding.via[0], finding.via[0]] },
      {
        ...finding,
        via: [{ ...finding.via[0], range: "<12.0.0" }],
      },
      {
        ...finding,
        via: [{ ...finding.via[0], severity: "high" }],
      },
    ])
      expect(matchesRemediatedCdkFinding(changed, receipt)).toBe(false);
    expect(
      matchesRemediatedCdkFinding(finding, { status: "NOT_VERIFIED" }),
    ).toBe(false);
    expect(
      matchesRemediatedCdkFinding(finding, {
        ...receipt,
        installedVersion: "11.0.9",
        installedTreeDigest:
          "sha256:b30627644b8e740f94fb8e87bbc0f0df4a235ff0635c92fce9a5c5676fca6ddf",
      }),
    ).toBe(false);
    expect(
      matchesRemediatedCdkFinding(
        {
          name: "aws-cdk-lib",
          severity: "moderate",
          nodes: ["node_modules/aws-cdk-lib"],
          via: ["minimatch", "another-dependency"],
        },
        receipt,
      ),
    ).toBe(false);
  });
});
