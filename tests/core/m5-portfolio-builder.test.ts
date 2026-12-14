import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  bindPortfolioAsset,
  buildArtifactBundle,
  extractArtifactBundle,
  preparePortfolio,
  serializeRegistryRecord,
  type ShapeAssetTemplate,
} from "../../packages/core/dist/index.js";

function template(
  kind: "DOMAIN_PACK" | "SKILL",
  name: string,
): ShapeAssetTemplate {
  return {
    schemaVersion: "shape.asset.v1",
    kind,
    recordType: kind === "SKILL" ? "SKILL" : "CUSTOM",
    name,
    displayName: kind === "SKILL" ? "Invoice Review Skill" : "Invoice Domain",
    version: "1.0.0",
    owner: { primary: "delivery-team", secondary: "grounding-team" },
    tier: "COMMUNITY",
    description:
      "Provides a customer-independent reusable delivery asset with explicit applicability, exact-version packaging, validation evidence, and known operational limits.",
    changelog: [
      {
        version: "1.0.0",
        date: "2026-09-21",
        change: "Introduced the reusable test asset.",
        authorAlias: "delivery-team",
      },
    ],
    source: { license: "MIT-0", provenance: "ORIGINAL" },
    applicability: {
      useCaseFamilies: ["procure-to-pay"],
      businessTasks: ["invoice-review"],
      compatibleTargets: ["agentcore-harness"],
      prerequisites: [],
      incompatibleWhen: [],
    },
    dependencies: [],
    activationRecipeRefs: ["recipe.invoice.bootstrap@1.0.0"],
    proof: {
      enforcement: "DOCUMENTED",
      knownLimitations: [
        "The test asset requires target-specific integration configuration.",
      ],
    },
    dataBoundary: {
      customerDataIncluded: false,
      customerIdentifiersIncluded: false,
      sanitizedForReuse: true,
    },
    lineage: { derivedFrom: [], replaces: [], supersededBy: [] },
    publicationState: "PUBLISHED",
  };
}

async function json(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

describe("M5 deterministic portfolio packaging", () => {
  it("bounds decoded bytes, encoded overhead, file count and directory traversal", async () => {
    const directory = await mkdtemp(join(tmpdir(), "shape-bounded-bundle-"));
    await writeFile(join(directory, "a.txt"), "1234");
    const exact = await buildArtifactBundle(directory);
    await expect(
      buildArtifactBundle(directory, { maxBundleBytes: 3 }),
    ).rejects.toMatchObject({ code: "E_RESOURCE_LIMIT" });
    await expect(
      buildArtifactBundle(directory, {
        maxArtifactBytes: exact.bytes.length - 1,
      }),
    ).rejects.toMatchObject({ code: "E_RESOURCE_LIMIT" });
    expect(
      (
        await buildArtifactBundle(directory, {
          maxBundleBytes: 4,
          maxFiles: 1,
          maxArtifactBytes: exact.bytes.length,
        })
      ).digest,
    ).toBe(exact.digest);
    await writeFile(join(directory, "b.txt"), "1");
    await expect(
      buildArtifactBundle(directory, { maxFiles: 1 }),
    ).rejects.toMatchObject({ code: "E_RESOURCE_LIMIT" });
    await mkdir(join(directory, "empty", "nested"), { recursive: true });
    await expect(
      buildArtifactBundle(directory, { maxEntries: 2 }),
    ).rejects.toMatchObject({ code: "E_RESOURCE_LIMIT" });
  });

  it("preserves the existing sorted-directory wire order rather than flat path order", async () => {
    const directory = await mkdtemp(join(tmpdir(), "shape-bundle-order-"));
    await mkdir(join(directory, "a"));
    await writeFile(join(directory, "a.txt"), "1");
    await writeFile(join(directory, "a", "z.txt"), "2");
    expect(
      (await buildArtifactBundle(directory)).bundle.files.map(
        (file) => file.path,
      ),
    ).toEqual(["a/z.txt", "a.txt"]);
  });
  it("builds stable bytes and changes the digest when content changes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "shape-bundle-"));
    await writeFile(join(directory, "b.txt"), "second\n");
    await writeFile(join(directory, "a.txt"), "first\n");

    const first = await buildArtifactBundle(directory);
    const second = await buildArtifactBundle(directory);
    expect(first).toEqual(second);
    expect(first.bundle.files.map((entry) => entry.path)).toEqual([
      "a.txt",
      "b.txt",
    ]);

    await writeFile(join(directory, "b.txt"), "changed\n");
    const changed = await buildArtifactBundle(directory);
    expect(changed.digest).not.toBe(first.digest);
  });

  it("extracts verified bundle files without traversal or overwrite", async () => {
    const source = await mkdtemp(join(tmpdir(), "shape-bundle-source-"));
    const destination = await mkdtemp(
      join(tmpdir(), "shape-bundle-destination-"),
    );
    await mkdir(join(source, "nested"));
    await writeFile(join(source, "nested", "asset.txt"), "verified\n");

    const { bundle } = await buildArtifactBundle(source);
    const result = await extractArtifactBundle(bundle, destination);

    expect(result.files).toEqual(["nested/asset.txt"]);
    expect(
      await readFile(join(destination, "nested", "asset.txt"), "utf8"),
    ).toBe("verified\n");
    await expect(
      extractArtifactBundle(bundle, destination),
    ).rejects.toMatchObject({ code: "E_CONFLICT" });

    await expect(
      extractArtifactBundle(
        {
          ...bundle,
          files: [{ ...bundle.files[0]!, path: "../escaped.txt" }],
        },
        await mkdtemp(join(tmpdir(), "shape-bundle-traversal-")),
      ),
    ).rejects.toMatchObject({ code: "E_BOUNDARY_VIOLATION" });

    await expect(
      extractArtifactBundle(
        {
          ...bundle,
          files: [
            {
              ...bundle.files[0]!,
              contentBase64: Buffer.from("tampered\n").toString("base64"),
            },
          ],
        },
        await mkdtemp(join(tmpdir(), "shape-bundle-tampered-")),
      ),
    ).rejects.toMatchObject({ code: "E_DIGEST_MISMATCH" });
  });

  it("prepares native and custom assets, then binds exact S3 versions", async () => {
    const root = await mkdtemp(join(tmpdir(), "shape-portfolio-"));
    const customDirectory = join(root, "domain");
    const skillDirectory = join(root, "skill");
    await mkdir(join(skillDirectory, "registry"), { recursive: true });
    await mkdir(customDirectory, { recursive: true });

    await json(
      join(customDirectory, "asset-template.json"),
      template("DOMAIN_PACK", "invoice-domain"),
    );
    await writeFile(
      join(customDirectory, "ontology.ttl"),
      "@prefix : <x:> .\n",
    );
    await json(
      join(skillDirectory, "asset-template.json"),
      template("SKILL", "invoice-review"),
    );
    await json(join(skillDirectory, "registry", "definition.json"), {
      name: "skill-invoice-review",
      description: "Review an invoice exception.",
      version: "1.0.0",
    });
    await writeFile(
      join(skillDirectory, "SKILL.md"),
      "---\nname: skill-invoice-review\ndescription: Review an invoice exception.\n---\n",
    );
    await json(join(root, "portfolio.json"), {
      schemaVersion: "shape.portfolio.v1",
      portfolioId: "invoice-test",
      assets: [
        { directory: "domain", templatePath: "asset-template.json" },
        {
          directory: "skill",
          templatePath: "asset-template.json",
          nativeDescriptor: {
            definitionPath: "registry/definition.json",
            dataSchemaVersion: "1.0",
            supplementalPath: "SKILL.md",
            supplementalSchemaVersion: "1.0",
          },
        },
      ],
    });

    const prepared = await preparePortfolio(join(root, "portfolio.json"));
    expect(prepared.map((entry) => entry.assetRef)).toEqual([
      "domain-pack.invoice-domain@1.0.0",
      "skill.invoice-review@1.0.0",
    ]);

    const customAsset = bindPortfolioAsset(prepared[0]!, {
      bucket: "shape-artifacts",
      key: "artifacts/domain/1.0.0/bundle.json",
      versionId: "domain-version-001",
    });
    const customRecord = serializeRegistryRecord(customAsset);
    expect(customRecord.descriptors.custom).toBeDefined();
    expect(customRecord.artifact.digest).toBe(prepared[0]!.digest);

    const skillAsset = bindPortfolioAsset(prepared[1]!, {
      bucket: "shape-artifacts",
      key: "artifacts/skill/1.0.0/bundle.json",
      versionId: "skill-version-001",
    });
    const skillRecord = serializeRegistryRecord(
      skillAsset,
      prepared[1]!.nativeDescriptor,
    );
    expect(skillRecord.descriptors.agentSkillsDefinition).toBeDefined();
    expect(skillRecord.descriptors.agentSkillsDefinition?.data).not.toContain(
      "SHAPE_DELIVERY_METADATA",
    );
    expect(skillRecord.description).toContain("SHAPE_DELIVERY_METADATA_V1=");
    expect(
      skillRecord.descriptors.agentSkillsDefinition?.additionalData?.skillMd
        ?.data,
    ).toContain("skill-invoice-review");
    expect(skillRecord.tags["shape:artifact-version-id"]).toBe(
      "skill-version-001",
    );
  });

  it("rejects duplicate exact asset references", async () => {
    const root = await mkdtemp(join(tmpdir(), "shape-portfolio-"));
    const directory = join(root, "domain");
    await mkdir(directory, { recursive: true });
    await json(
      join(directory, "asset-template.json"),
      template("DOMAIN_PACK", "invoice-domain"),
    );
    await json(join(root, "portfolio.json"), {
      schemaVersion: "shape.portfolio.v1",
      portfolioId: "duplicate-test",
      assets: [
        { directory: "domain", templatePath: "asset-template.json" },
        { directory: "domain", templatePath: "asset-template.json" },
      ],
    });

    await expect(
      preparePortfolio(join(root, "portfolio.json")),
    ).rejects.toMatchObject({ code: "E_CONFLICT" });
  });
});
