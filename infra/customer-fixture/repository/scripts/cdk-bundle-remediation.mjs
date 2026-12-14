import { createHash } from "node:crypto";
import {
  cp,
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

export const CDK_VERSION = "2.278.0";
export const MATCHER_VERSION = "11.0.10";
const originalMatcherVersion = "11.0.9";
const originalTreeDigest =
  "sha256:b30627644b8e740f94fb8e87bbc0f0df4a235ff0635c92fce9a5c5676fca6ddf";
const replacementTreeDigest =
  "sha256:17c176ecb58aaa7f4f93383f308dfe74c6f477aab27fd80c03517399151b5603";
const matcherLocation = "node_modules/aws-cdk-lib/node_modules/minimatch";
const advisory = "https://github.com/advisories/GHSA-3924-r96c-gp9w";
const bundledAdvisories = [
  { url: advisory, severity: "low", range: ">=11.0.6 <=11.0.9" },
];

export async function packageTreeDigest(root) {
  const hash = createHash("sha256");
  const visit = async (directory, prefix = "") => {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const name = `${prefix}${entry.name}`;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        hash.update(`directory:${name}\0`);
        await visit(path, `${name}/`);
      } else if (entry.isFile()) {
        const bytes = await readFile(path);
        hash.update(`file:${name}:${bytes.length}\0`).update(bytes);
      } else {
        throw new Error("Unexpected link or special file in matcher package.");
      }
    }
  };
  if (!(await lstat(root)).isDirectory())
    throw new Error("Expected a real matcher directory, not a symlink.");
  await visit(root);
  return `sha256:${hash.digest("hex")}`;
}

async function metadata(path) {
  return JSON.parse(await readFile(join(path, "package.json"), "utf8"));
}

async function assertContext(root) {
  const lock = JSON.parse(
    await readFile(join(root, "package-lock.json"), "utf8"),
  );
  const cdk = await metadata(join(root, "node_modules/aws-cdk-lib"));
  const matcher = await metadata(join(root, "node_modules/minimatch"));
  if (
    cdk.name !== "aws-cdk-lib" ||
    cdk.version !== CDK_VERSION ||
    lock.packages?.["node_modules/aws-cdk-lib"]?.version !== CDK_VERSION ||
    matcher.name !== "minimatch" ||
    matcher.version !== MATCHER_VERSION ||
    lock.packages?.["node_modules/minimatch"]?.version !== MATCHER_VERSION ||
    lock.packages?.[matcherLocation]?.version !== originalMatcherVersion ||
    lock.packages?.[matcherLocation]?.inBundle !== true
  )
    throw new Error(
      "CDK/matcher pins changed; requalify the bundle remediation.",
    );
  if (
    (await packageTreeDigest(join(root, "node_modules/minimatch"))) !==
    replacementTreeDigest
  )
    throw new Error("The approved replacement matcher bytes changed.");
}

export async function verifyCdkBundleRemediation(root = process.cwd()) {
  root = resolve(root);
  await assertContext(root);
  const target = join(root, matcherLocation);
  const matcher = await metadata(target);
  const requireFromCdk = createRequire(
    join(root, "node_modules/aws-cdk-lib/package.json"),
  );
  if (
    matcher.name !== "minimatch" ||
    matcher.version !== MATCHER_VERSION ||
    (await packageTreeDigest(target)) !== replacementTreeDigest ||
    (await realpath(requireFromCdk.resolve("minimatch/package.json"))) !==
      (await realpath(join(target, "package.json")))
  )
    throw new Error("CDK does not resolve the exact approved fixed matcher.");
  return {
    status: "VERIFIED_INSTALLED_REPLACEMENT",
    cdkVersion: CDK_VERSION,
    location: matcherLocation,
    originalVersion: originalMatcherVersion,
    installedVersion: MATCHER_VERSION,
    installedTreeDigest: replacementTreeDigest,
    advisory,
    advisories: bundledAdvisories.map((entry) => ({ ...entry })),
    waiver: false,
  };
}

export async function repairCdkBundle(root = process.cwd()) {
  root = resolve(root);
  await assertContext(root);
  const target = join(root, matcherLocation);
  const current = await metadata(target);
  if (current.version === MATCHER_VERSION)
    return verifyCdkBundleRemediation(root);
  if (
    current.name !== "minimatch" ||
    current.version !== originalMatcherVersion ||
    (await packageTreeDigest(target)) !== originalTreeDigest
  )
    throw new Error("Unexpected original CDK matcher; no files were replaced.");
  const staging = await mkdtemp(
    join(root, "node_modules/aws-cdk-lib/node_modules/.shape-minimatch-"),
  );
  const replacement = join(staging, "replacement");
  const backup = join(staging, "original");
  let moved = false;
  try {
    await cp(join(root, "node_modules/minimatch"), replacement, {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
    if ((await packageTreeDigest(replacement)) !== replacementTreeDigest)
      throw new Error(
        "Staged matcher bytes do not match the approved package.",
      );
    await rename(target, backup);
    moved = true;
    try {
      await rename(replacement, target);
      return await verifyCdkBundleRemediation(root);
    } catch (error) {
      // Restore the exact original dependency if installation cannot complete.
      await rm(target, { recursive: true, force: true });
      await rename(backup, target);
      moved = false;
      throw error;
    }
  } finally {
    if (!moved || (await lstat(target)).isDirectory())
      await rm(staging, { recursive: true, force: true });
  }
}

export function matchesRemediatedCdkFinding(finding, receipt) {
  if (
    receipt?.status !== "VERIFIED_INSTALLED_REPLACEMENT" ||
    receipt.installedTreeDigest !== replacementTreeDigest ||
    finding.severity !== "low" ||
    !Array.isArray(finding.nodes) ||
    finding.nodes.length !== 1 ||
    !Array.isArray(finding.via)
  )
    return false;
  if (finding.name === "aws-cdk-lib")
    return (
      finding.nodes[0] === "node_modules/aws-cdk-lib" &&
      finding.via.length === 1 &&
      finding.via[0] === "minimatch"
    );
  return (
    finding.name === "minimatch" &&
    finding.nodes[0] === matcherLocation &&
    finding.via.length === bundledAdvisories.length &&
    bundledAdvisories.every((expected) =>
      finding.via.some(
        (actual) =>
          actual?.url === expected.url &&
          actual?.severity === expected.severity &&
          actual?.range === expected.range,
      ),
    )
  );
}
