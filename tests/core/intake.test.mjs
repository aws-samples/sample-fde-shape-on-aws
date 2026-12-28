import { spawnSync } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import {
  boundContributions,
  contributionPreview,
  createContributionPorts,
} from "../../integrations/setup/contributions.mjs";
import {
  bindPortfolioAsset,
  preparePortfolio,
  serializeRegistryRecord,
  resolveSelectionWorkflow,
  approveBuilderSelection,
  prepareActivationWorkflow,
  sha256Bytes,
} from "../../packages/core/dist/index.js";

const example = resolve("skills/shape-intake/assets/example");
const portfolio = join(example, "portfolio.json");

async function copyDraft() {
  const root = await mkdtemp(join(tmpdir(), "shape-intake-"));
  await cp(example, root, { recursive: true });
  return root;
}

function validate(file, ...args) {
  return spawnSync(
    process.execPath,
    [
      "packages/cli/dist/index.js",
      "portfolio",
      "validate",
      file,
      "--json",
      ...args,
    ],
    { encoding: "utf8", env: { PATH: process.env.PATH } },
  );
}

it("prepares a native agent card and plans the receiving pod's exact files", async () => {
  const assets = await preparePortfolio(portfolio);
  const records = new Map();
  for (const prepared of assets) {
    const asset = bindPortfolioAsset(prepared, {
      bucket: "example-assets",
      key: prepared.directory,
      versionId: "v1",
    });
    const record = serializeRegistryRecord(asset, prepared.nativeDescriptor);
    if (asset.kind === "AGENT") {
      expect(record.descriptors.a2aAgentCard.dataSchemaVersion).toBe("0.3");
      expect(
        JSON.parse(record.descriptors.a2aAgentCard.data).protocolVersion,
      ).toBe("0.3.0");
      expect(JSON.parse(record.descriptors.a2aAgentCard.data)).toEqual(
        JSON.parse(
          Buffer.from(
            prepared.bundle.files.find((f) => f.path === "agent-card.json")
              .contentBase64,
            "base64",
          ).toString(),
        ),
      );
    }
    records.set(prepared.assetRef, {
      ...record,
      status: "APPROVED",
      recordId: prepared.directory,
    });
  }
  // Simulate only the remote stores and human inputs, not AWS search ranking.
  const ports = {
    getApprovedRecord: async (ref) => records.get(ref),
    getArtifact: async (ref) => ({
      ...ref,
      bytes: assets.find((a) => a.digest === ref.digest).bytes,
    }),
  };
  const rootAssetRef = "harness-blueprint.receipt-review@1.0.0";
  const { discovery, selectedAssetRefs } = await resolveSelectionWorkflow(
    {
      intent: {
        schemaVersion: "shape.builder-intent.v1",
        requestDigest: sha256Bytes("Compare reordered lines"),
        useCaseAlias: "receipt-review",
        businessOutcome: "Find mismatches in reordered receipt lines.",
        requiredCapabilities: ["receipt-review"],
        targetPlatforms: ["document-review"],
        constraints: ["read-only"],
      },
      offeredAssetRefs: [rootAssetRef],
      rootAssetRef,
    },
    ports,
  );
  expect(selectedAssetRefs).toEqual(assets.map((a) => a.assetRef).sort());
  expect(
    discovery.candidates.find((c) => c.kind === "SKILL").description,
  ).toContain("suppliers can reorder lines");
  const discoveredSkill = discovery.candidates.find((c) => c.kind === "SKILL");
  expect(discoveredSkill.description).toContain("never authorizes payment");
  expect(discoveredSkill.knownLimitations.join(" ")).toContain(
    "Never use it to approve payments",
  );
  const selectionApproval = approveBuilderSelection({
    discovery,
    selectedAssetRefs,
    approvedByAlias: "pod-b",
    approvedAt: "2026-12-02T12:00:00Z",
    approvalMechanism: "TERMINAL_CONFIRMATION",
    mode: "EXTEND",
  });
  const repoRoot = await mkdtemp(join(tmpdir(), "shape-receiver-"));
  await writeFile(join(repoRoot, "README.md"), "# Receiver");
  const { plan } = await prepareActivationWorkflow(
    {
      repoRoot,
      artifactsRoot: join(repoRoot, "verified"),
      discovery,
      selectionApproval,
      inspection: {
        allowlist: ["README.md"],
        confirmedByAlias: "pod-b",
        useCaseAlias: "receipt-review",
      },
      recipeSource: { assetRef: rootAssetRef, path: "extend.json" },
      mode: "EXTEND",
    },
    ports,
  );
  expect(plan.actions.map((a) => a.targetPath).sort()).toEqual([
    "examples/receipt-review/SKILL.md",
    "examples/receipt-review/agent-card.json",
  ]);
});

it("previews exact files and digests locally without returning file contents", async () => {
  const result = validate(portfolio);
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  const preview = JSON.parse(result.stdout);
  expect(preview.assets.map((a) => a.digest)).toEqual(
    (await preparePortfolio(portfolio)).map((a) => a.digest),
  );
  expect(preview.assets[1].files).toContain("agent-card.json");
  expect(result.stdout).not.toContain("example.invalid");
  expect(result.stdout).not.toContain("contentBase64");
});

it("rejects an unexpected staged file instead of silently adding it to the reviewed set", async () => {
  const root = await copyDraft();
  const file = join(root, "portfolio.json");
  const expected = join(root, "review.json");
  const paths = (await preparePortfolio(file)).flatMap((a) =>
    a.bundle.files.map((f) => a.directory + "/" + f.path),
  );
  await writeFile(expected, JSON.stringify(paths));
  expect(validate(file, "--expect-files", expected).status).toBe(0);
  await writeFile(join(root, "skill", "private-note.txt"), "excluded example");
  const result = validate(file, "--expect-files", expected);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("file list");
  expect(result.stderr).not.toContain("excluded example");
});

it("accepts a nested asset directory and rejects a linked directory alias", async () => {
  const root = await copyDraft();
  const path = join(root, "portfolio.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  const entry = manifest.assets[0];
  const draft = { ...manifest, assets: [entry] };
  await mkdir(join(root, "staged"));
  await cp(join(root, "skill"), join(root, "staged", "skill"), {
    recursive: true,
  });
  entry.directory = "staged/skill";
  await writeFile(path, JSON.stringify(draft));
  expect(validate(path).status).toBe(0);

  await symlink("staged", join(root, "alias"), "dir");
  entry.directory = "alias/skill";
  await writeFile(path, JSON.stringify(draft));
  const result = validate(path);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("without symbolic links");
});

it("rejects a missing agent descriptor and malformed card before submission", async () => {
  const root = await copyDraft();
  const path = join(root, "portfolio.json");
  await writeFile(join(root, "agent/agent-card.json"), "{}");
  await expect(preparePortfolio(path)).rejects.toThrow(/agent card/i);
  const manifest = JSON.parse(await readFile(path, "utf8"));
  delete manifest.assets[1].nativeDescriptor;
  await writeFile(path, JSON.stringify(manifest));
  await expect(preparePortfolio(path)).rejects.toThrow(/descriptor/i);
});

it.each([
  ["SKILL", "dataSchemaVersion", 0, undefined, "Native descriptor"],
  ["SKILL", "supplementalSchemaVersion", 0, 1, "Supplemental descriptor"],
  ["MCP", "dataSchemaVersion", 1, 1, "Native descriptor"],
  ["MCP", "supplementalSchemaVersion", 1, undefined, "Supplemental descriptor"],
])(
  "rejects an invalid %s descriptor field %s",
  async (_kind, field, index, value, label) => {
    const source = resolve("assets/p2p");
    const root = await mkdtemp(join(tmpdir(), "shape-descriptor-"));
    const manifest = JSON.parse(
      await readFile(join(source, "portfolio.json"), "utf8"),
    );
    const entry = manifest.assets[index];
    await cp(join(source, entry.directory), join(root, entry.directory), {
      recursive: true,
    });
    const file = join(root, "portfolio.json");
    const draft = { ...manifest, assets: [entry] };
    await writeFile(file, JSON.stringify(draft));
    expect(validate(file).status).toBe(0);

    entry.nativeDescriptor[field] = value;
    await writeFile(file, JSON.stringify(draft));
    const result = validate(file);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `${label} schema version must be a string.`,
    );
  },
);

function publisherConfig(root) {
  return {
    mode: "partner",
    capabilities: ["submit"],
    region: "us-west-2",
    registryId: "example-registry",
    artifactBucket: "example-assets",
    artifactPrefix: "artifacts/",
    portfolioPath: join(root, "portfolio.json"),
  };
}

it.each(["DRAFT", "DEPRECATED", "QUARANTINED"])(
  "validates %s locally but rejects submission before creating AWS ports",
  async (state) => {
    const root = await copyDraft();
    const config = publisherConfig(root);
    const path = join(root, "agent/asset-template.json");
    const template = JSON.parse(await readFile(path, "utf8"));
    template.publicationState = state;
    await writeFile(path, JSON.stringify(template));
    expect(validate(config.portfolioPath).status).toBe(0);

    const agent = (await boundContributions(config)).find(
      (a) => a.template.kind === "AGENT",
    );
    const operation = "submit-contribution";
    const preview = contributionPreview(config, agent, operation);
    const publicationPorts = vi.fn();
    expect(() =>
      createContributionPorts(config, agent, operation, preview, {
        publicationPorts,
      }),
    ).toThrow(new RegExp(state + ".*PUBLISHED"));
    expect(publicationPorts).not.toHaveBeenCalled();
  },
);

it("hands the exact reviewed agent to a bound publisher and detects later changes", async () => {
  const root = await copyDraft();
  const config = publisherConfig(root);
  const agent = (await boundContributions(config)).find(
    (a) => a.template.kind === "AGENT",
  );
  const operation = "submit-contribution";
  const preview = contributionPreview(config, agent, operation);
  const publisher = createContributionPorts(config, agent, operation, preview, {
    findRecord: async () => undefined,
    publicationPorts: () => ({
      publishArtifact: async ({ key }) => ({
        bucket: config.artifactBucket,
        key,
        versionId: "v1",
      }),
      submit: async ({ record }) => record,
    }),
  });
  expect(await publisher.readPackageDigest()).toBe(preview.packageDigest);
  const record = await publisher.execute();
  expect(record.descriptors.a2aAgentCard.dataSchemaVersion).toBe("0.3");
  expect(record.artifact.digest).toBe(preview.packageDigest);
  await writeFile(join(root, "agent", "review.md"), "Changed after preview.");
  expect(await publisher.readPackageDigest()).not.toBe(preview.packageDigest);
});
