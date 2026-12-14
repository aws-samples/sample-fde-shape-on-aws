import { spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  realpath,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
const compiledSchemaModule = pathToFileURL(
  join(projectRoot, "packages/core/dist/schema/index.js"),
).href;

async function customerDirectory() {
  const customerRoot = await mkdtemp(
    join(tmpdir(), "shape-outside-installation-"),
  );
  await mkdir(join(customerRoot, "contracts"));
  // A customer project must not be able to replace installed validation defaults.
  await writeFile(
    join(customerRoot, "contracts/shape.customer-decoy.v1.json"),
    JSON.stringify({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "shape.customer-decoy.v1",
      type: "object",
    }),
  );
  return customerRoot;
}

function runOutside(customerRoot, program) {
  return spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--input-type=module", "--eval", program],
    { cwd: customerRoot, encoding: "utf8", timeout: 30000 },
  );
}

describe("installation-owned schema discovery outside the checkout", () => {
  it.each(["src/schema/index.ts", "dist/schema/index.js"])(
    "loads installed contracts from %s rather than the customer's cwd",
    async (relativeModule) => {
      const customerRoot = await customerDirectory();
      const schemaModule = pathToFileURL(
        join(projectRoot, "packages/core", relativeModule),
      ).href;
      const result = runOutside(
        customerRoot,
        `
          const { loadShapeSchemas } = await import(${JSON.stringify(schemaModule)});
          const schemas = await loadShapeSchemas();
          console.log(JSON.stringify({
            directory: schemas.directory,
            names: schemas.names,
            invalidAssetAccepted: schemas.validate("shape.asset.v1", {}).valid,
          }));
        `,
      );
      expect(result.status, result.stderr).toBe(0);
      const loaded = JSON.parse(result.stdout);
      expect(loaded.directory).toBe(join(projectRoot, "contracts"));
      expect(loaded.names).toContain("shape.asset.v1.json");
      expect(loaded.names).not.toContain("shape.customer-decoy.v1.json");
      expect(loaded.invalidAssetAccepted).toBe(false);
    },
  );

  it("preserves explicitly authorized contract-directory overrides outside the checkout", async () => {
    const customerRoot = await customerDirectory();
    const result = runOutside(
      customerRoot,
      `
        const { loadShapeSchemas } = await import(${JSON.stringify(compiledSchemaModule)});
        const { resolve } = await import("node:path");
        const schemas = await loadShapeSchemas(resolve("contracts"));
        console.log(JSON.stringify(schemas.names));
      `,
    );
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(["shape.customer-decoy.v1.json"]);
  });

  it("fails closed when installation contracts are absent instead of using customer contracts", async () => {
    const customerRoot = await customerDirectory();
    const installation = join(customerRoot, "isolated-installation");
    const moduleDirectory = join(installation, "packages/core/dist/schema");
    await mkdir(moduleDirectory, { recursive: true });
    await writeFile(
      join(installation, "package.json"),
      JSON.stringify({ type: "module" }),
    );
    await symlink(
      resolve(projectRoot, "node_modules"),
      join(installation, "node_modules"),
      "dir",
    );
    await copyFile(
      join(projectRoot, "packages/core/dist/schema/index.js"),
      join(moduleDirectory, "index.js"),
    );
    const isolatedModule = pathToFileURL(
      join(moduleDirectory, "index.js"),
    ).href;
    const result = runOutside(
      customerRoot,
      `
        const { loadShapeSchemas } = await import(${JSON.stringify(isolatedModule)});
        console.log(JSON.stringify((await loadShapeSchemas()).names));
      `,
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("ENOENT");
    expect(result.stderr).toContain(
      join(await realpath(installation), "contracts"),
    );
  });

  it("prepares a real verified activation plan through a linked workspace from an unrelated customer directory", async () => {
    const customerRoot = await customerDirectory();
    await mkdir(join(customerRoot, "node_modules/@project-shape"), {
      recursive: true,
    });
    await symlink(
      join(projectRoot, "packages/core"),
      join(customerRoot, "node_modules/@project-shape/core"),
      "dir",
    );
    const fixtureModule = pathToFileURL(
      join(projectRoot, "reference/partner-extension/workflow.mjs"),
    ).href;
    const result = runOutside(
      customerRoot,
      `
        const shape = await import("@project-shape/core");
        const { createDocumentCatalog, prepareDocumentEngagement } =
          await import(${JSON.stringify(fixtureModule)});
        const { join } = await import("node:path");
        const root = process.cwd();
        const catalog = await createDocumentCatalog(join(root, "catalog"));
        const customer = await prepareDocumentEngagement(join(root, "repository"), catalog);
        const bundle = await shape.buildArtifactBundle(catalog.artifactRoot);
        const assets = [catalog.asset, catalog.blueprint].map((asset, index) => ({
          ...asset,
          dependencies: index ? [shape.assetRef(catalog.asset)] : [],
          applicability: { ...asset.applicability, compatibleTargets: ["document-runtime"] },
          source: {
            ...asset.source,
            uri: "s3://synthetic-partner-artifacts/artifacts/" + index + "?versionId=exact-version",
            immutableRef: "versionId:exact-version",
            digest: bundle.digest,
          },
        }));
        const records = new Map(assets.map((asset, index) => [
          shape.assetRef(asset),
          { recordId: "synthetic-record-" + index, status: "APPROVED",
            ...shape.serializeRegistryRecord(asset) },
        ]));
        const ports = {
          async getApprovedRecord(ref) {
            if (!records.has(ref)) throw new Error("Exact approved fixture missing.");
            return records.get(ref);
          },
          async getArtifact(reference) { return { ...reference, bytes: bundle.bytes }; },
        };
        const rootAssetRef = shape.assetRef(assets[1]);
        const resolved = await shape.resolveSelectionWorkflow({
          intent: {
            schemaVersion: "shape.builder-intent.v1",
            requestDigest: shape.sha256Bytes("Synthetic document-review problem."),
            useCaseAlias: "document-review",
            businessOutcome: "Use an approved document freshness policy.",
            requiredCapabilities: ["evidence-freshness"],
            targetPlatforms: ["document-runtime"],
            constraints: ["preserve-customer-files"],
          },
          offeredAssetRefs: [rootAssetRef],
          rootAssetRef,
        }, ports);
        const selectionApproval = shape.approveBuilderSelection({
          discovery: resolved.discovery,
          selectedAssetRefs: resolved.selectedAssetRefs,
          approvedByAlias: "fixture-owner",
          approvedAt: "2026-11-17T20:00:00.000Z",
          approvalMechanism: "TERMINAL_CONFIRMATION",
          mode: "EXTEND",
        });
        const prepared = await shape.prepareActivationWorkflow({
          discovery: resolved.discovery,
          selectionApproval,
          repoRoot: customer.repoRoot,
          artifactsRoot: join(root, "verified-artifacts"),
          inspection: {
            allowlist: ["README.md"],
            confirmedByAlias: "fixture-owner",
            useCaseAlias: "document-review",
          },
          recipe: {
            ...customer.recipe,
            handoffs: [{
              tool: "partner-document-runtime", operation: "document-freshness",
              workingDirectory: ".", execution: "OPERATOR_REQUIRED",
            }],
          },
          mode: "EXTEND",
        }, ports);
        console.log(JSON.stringify({
          schemaDirectory: (await shape.loadShapeSchemas()).directory,
          dryRun: prepared.plan.dryRun,
          selectedAssetCount: prepared.selectedAssets.length,
          plannedPaths: prepared.plan.actions.map((action) => action.targetPath),
        }));
      `,
    );
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      schemaDirectory: join(projectRoot, "contracts"),
      dryRun: true,
      selectedAssetCount: 2,
      plannedPaths: [
        "document-review/DECISION.md",
        "document-review/policy.json",
      ],
    });
  });
});
