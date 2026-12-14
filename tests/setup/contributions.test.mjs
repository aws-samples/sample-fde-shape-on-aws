import { mkdir, mkdtemp, realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  bindPortfolioAsset,
  preparePortfolio,
  runWorkflowOperation,
  serializeRegistryRecord,
} from "../../packages/core/dist/index.js";
import {
  contributionPreview,
  createContributionPorts,
} from "../../integrations/setup/contributions.mjs";
import { connectionAdapter } from "../../integrations/aws/configured-connection.mjs";
import {
  installSamples,
  reviewSamples,
} from "../../integrations/setup/samples.mjs";
import { connection } from "./fixtures.mjs";

let assets;
const config = connection(resolve("."), {
  mode: "partner",
  expectedAccount: "111111111111",
  capabilities: ["browse", "submit", "curate"],
  publisherProfile: "synthetic-publisher",
  curatorProfile: "synthetic-curator",
  portfolioPath: resolve("assets/p2p/portfolio.json"),
});
beforeAll(async () => {
  assets = await preparePortfolio(config.portfolioPath);
});

function fixture() {
  const aws = {
    publishArtifact: vi.fn(async ({ key }) => ({
      bucket: config.artifactBucket,
      key,
      versionId: "immutable-version",
    })),
    submit: vi.fn(async () => ({
      status: "PENDING_APPROVAL",
      recordId: "synthetic-record",
    })),
    review: vi.fn(),
    approve: vi.fn(async () => ({ status: "APPROVED" })),
  };
  return {
    aws,
    dependencies: {
      publicationPorts: () => aws,
      prepare: async () => assets,
      findRecord: async () => undefined,
      verifyIdentity: async () => {},
    },
  };
}
describe("partner setup composes existing contribution workflows", () => {
  it("verifies exact submitted sample bytes before requesting curator approval", async () => {
    const asset = assets[0];
    const { aws, dependencies } = fixture();
    const record = serializeRegistryRecord(
      bindPortfolioAsset(asset, {
        bucket: config.artifactBucket,
        key: contributionPreview(config, asset, "submit-contribution")
          .artifactKey,
        versionId: "immutable-version",
      }),
      asset.nativeDescriptor,
    );
    aws.review.mockResolvedValue({ ...record, status: "PENDING_APPROVAL" });
    const requestApproval = vi.fn(async () => true);
    const readArtifact = vi.fn(async () => ({ bytes: asset.bytes }));
    const result = await reviewSamples(config, {
      ...dependencies,
      prepare: async () => [asset],
      findRecord: async () => ({ recordId: "synthetic-record" }),
      readArtifact,
      requestApproval,
      reason:
        "Inspected supplied source, matching tolerance decisions and synthetic data boundaries.",
    });
    expect(result.completed).toEqual([
      { assetRef: asset.assetRef, status: "APPROVED" },
    ]);
    expect(readArtifact).toHaveBeenCalledTimes(2);
    expect(aws.approve).toHaveBeenCalledTimes(1);
    expect(requestApproval).toHaveBeenCalledTimes(1);
  });
  it("never approves changed sample content, missing reasons or declined curator requests", async () => {
    const asset = assets[0];
    for (const kind of ["changed-content", "no-reason", "declined"]) {
      const { aws, dependencies } = fixture();
      const record = serializeRegistryRecord(
        bindPortfolioAsset(asset, {
          bucket: config.artifactBucket,
          key: contributionPreview(config, asset, "submit-contribution")
            .artifactKey,
          versionId: "immutable-version",
        }),
        asset.nativeDescriptor,
      );
      aws.review.mockResolvedValue(record);
      const requestApproval = vi.fn(async () => kind !== "declined");
      await expect(
        reviewSamples(config, {
          ...dependencies,
          prepare: async () => [asset],
          findRecord: async () => ({ recordId: "synthetic-record" }),
          readArtifact: async () => ({
            bytes:
              kind === "changed-content" ? Buffer.from("changed") : asset.bytes,
          }),
          requestApproval,
          ...(kind !== "no-reason"
            ? {
                reason: "Inspected synthetic source and its documented limits.",
              }
            : {}),
        }),
      ).rejects.toThrow();
      expect(aws.approve).not.toHaveBeenCalled();
      if (kind !== "declined") expect(requestApproval).not.toHaveBeenCalled();
    }
  });
  it("retains verified approvals and approves only the pending sample on rerun", async () => {
    const selected = assets.slice(0, 2);
    const { aws, dependencies } = fixture();
    const records = selected.map((asset, index) => ({
      ...serializeRegistryRecord(
        bindPortfolioAsset(asset, {
          bucket: config.artifactBucket,
          key: contributionPreview(config, asset, "submit-contribution")
            .artifactKey,
          versionId: "immutable-version",
        }),
        asset.nativeDescriptor,
      ),
      status: index === 0 ? "APPROVED" : "PENDING_APPROVAL",
    }));
    aws.review.mockImplementation(
      async ({ recordId }) =>
        records[selected.findIndex((asset) => asset.assetRef === recordId)],
    );
    const readArtifact = vi.fn(async (_config, reference) => ({
      bytes: selected.find((asset) => asset.digest === reference.digest).bytes,
    }));
    const result = await reviewSamples(config, {
      ...dependencies,
      prepare: async () => selected,
      findRecord: async (_config, asset) => ({ recordId: asset.assetRef }),
      readArtifact,
      requestApproval: async () => true,
      reason:
        "Verified exact synthetic source; retain existing Registry approvals.",
    });
    expect(result.completed).toEqual(
      selected.map((asset) => ({
        assetRef: asset.assetRef,
        status: "APPROVED",
      })),
    );
    expect(readArtifact).toHaveBeenCalledTimes(4);
    expect(aws.approve).toHaveBeenCalledTimes(1);
    expect(aws.approve).toHaveBeenCalledWith(
      expect.objectContaining({ recordId: selected[1].assetRef }),
    );
  });
  it("requires the exact host-bound preview and fresh core approval before AWS writes", async () => {
    const { aws, dependencies } = fixture();
    const asset = assets[0];
    const preview = contributionPreview(config, asset, "submit-contribution");
    const ports = createContributionPorts(
      config,
      asset,
      "submit-contribution",
      preview,
      dependencies,
    );
    await expect(
      runWorkflowOperation(
        "submit-contribution",
        {
          packageDigest: asset.digest,
          preview,
        },
        { publicationPorts: ports, requestApproval: async () => false },
      ),
    ).rejects.toThrow("did not approve");
    expect(aws.publishArtifact).not.toHaveBeenCalled();
    const result = await runWorkflowOperation(
      "submit-contribution",
      {
        packageDigest: asset.digest,
        preview,
      },
      {
        publicationPorts: ports,
        // Simulated test approval, not evidence of a real coding-agent form.
        requestApproval: async () => true,
      },
    );
    expect(result.status).toBe("PENDING_APPROVAL");
    expect(aws.submit).toHaveBeenCalledWith({
      record: expect.objectContaining({ recordType: "SKILL" }),
    });
    expect(aws.approve).not.toHaveBeenCalled();
  });
  it("does not admit request-chosen locators, source paths or changed package bytes", async () => {
    const { aws, dependencies } = fixture();
    const asset = assets[0];
    const preview = contributionPreview(config, asset, "submit-contribution");
    expect(() =>
      createContributionPorts(
        config,
        asset,
        "submit-contribution",
        {
          ...preview,
          artifactBucket: "unapproved-destination",
        },
        dependencies,
      ),
    ).toThrow("host-bound");
    const ports = createContributionPorts(
      config,
      asset,
      "submit-contribution",
      preview,
      dependencies,
    );
    await expect(
      runWorkflowOperation(
        "submit-contribution",
        { packageDigest: asset.digest, preview },
        {
          publicationPorts: ports,
          requestApproval: async () => {
            dependencies.prepare = async () => [
              { ...asset, digest: `sha256:${"a".repeat(64)}` },
            ];
            return true;
          },
        },
      ),
    ).rejects.toThrow("changed");
    const changed = createContributionPorts(
      config,
      asset,
      "submit-contribution",
      preview,
      {
        ...dependencies,
        prepare: async () => [{ ...asset, digest: `sha256:${"b".repeat(64)}` }],
      },
    );
    await expect(
      runWorkflowOperation(
        "submit-contribution",
        { packageDigest: asset.digest, preview },
        {
          publicationPorts: changed,
          requestApproval: async () => true,
        },
      ),
    ).rejects.toThrow("changed");
    expect(aws.publishArtifact).not.toHaveBeenCalled();
  });
  it("reuses the exact existing Registry identity and preserves its actual approved state on retry", async () => {
    const { aws, dependencies } = fixture();
    const asset = assets[0];
    dependencies.findRecord = async () => ({ recordId: "existing-record" });
    aws.submit.mockResolvedValue({
      status: "APPROVED",
      recordId: "existing-record",
    });
    const preview = contributionPreview(config, asset, "submit-contribution");
    const ports = createContributionPorts(
      config,
      asset,
      "submit-contribution",
      preview,
      dependencies,
    );
    const result = await runWorkflowOperation(
      "submit-contribution",
      {
        packageDigest: asset.digest,
        preview,
      },
      { publicationPorts: ports, requestApproval: async () => true },
    );
    expect(aws.submit).toHaveBeenCalledWith({
      record: expect.any(Object),
      recordId: "existing-record",
    });
    expect(result.status).toBe("APPROVED");
    expect(aws.approve).not.toHaveBeenCalled();
  });
  it("reviews the exact submitted record and delegates independent curator approval", async () => {
    const asset = assets[0];
    const { aws, dependencies } = fixture();
    const record = serializeRegistryRecord(
      bindPortfolioAsset(asset, {
        bucket: config.artifactBucket,
        key: contributionPreview(config, asset, "submit-contribution")
          .artifactKey,
        versionId: "immutable-version",
      }),
      asset.nativeDescriptor,
    );
    aws.review.mockResolvedValue({
      ...record,
      status: "PENDING_APPROVAL",
      recordId: "synthetic-record",
    });
    dependencies.findRecord = async () => ({ recordId: "synthetic-record" });
    const preview = contributionPreview(
      config,
      asset,
      "approve-contribution",
      "Reviewed the source, license, decisions and limits.",
    );
    expect(() =>
      createContributionPorts(
        config,
        asset,
        "approve-contribution",
        contributionPreview(
          config,
          asset,
          "approve-contribution",
          "REPLACE_WITH_YOUR_CONTENT_REVIEW_REASON",
        ),
        dependencies,
      ),
    ).toThrow("concrete review reason");
    const ports = createContributionPorts(
      config,
      asset,
      "approve-contribution",
      preview,
      dependencies,
    );
    await runWorkflowOperation(
      "approve-contribution",
      { packageDigest: asset.digest, preview },
      {
        publicationPorts: ports,
        requestApproval: async () => true,
      },
    );
    expect(aws.approve).toHaveBeenCalledWith({
      recordId: "synthetic-record",
      reason: preview.reason,
      expectedRecord: record,
    });
    expect(aws.publishArtifact).not.toHaveBeenCalled();
    aws.review.mockResolvedValue({
      ...record,
      ...serializeRegistryRecord(
        bindPortfolioAsset(
          { ...asset, digest: `sha256:${"a".repeat(64)}` },
          {
            bucket: config.artifactBucket,
            key: contributionPreview(config, asset, "submit-contribution")
              .artifactKey,
            versionId: "immutable-version",
          },
        ),
        asset.nativeDescriptor,
      ),
    });
    await expect(ports.execute()).rejects.toThrow();
  });
  it("rejects customer authority, wrong workspaces and unknown digests before publication", async () => {
    const { dependencies } = fixture();
    const customer = await connectionAdapter(
      connection(resolve(".")),
      dependencies,
    );
    await expect(
      customer.createWorkflowContext("submit-contribution", {
        packageDigest: assets[0].digest,
        preview: {},
      }),
    ).rejects.toThrow("no publisher");
    const partner = await connectionAdapter(config, dependencies);
    await expect(
      partner.createWorkflowContext("submit-contribution", {
        packageDigest: `sha256:${"a".repeat(64)}`,
        preview: {},
      }),
    ).rejects.toThrow("host-bound");
    await expect(
      partner.createWorkflowContext("inspect-activation", {
        repoRoot: resolve(".."),
        planId: "test",
      }),
    ).rejects.toThrow("host-authorized");
  });
  it("rejects contribution directories that escape through a leaf or parent symlink", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "shape-contribution-boundary-")),
    );
    const workspace = join(root, "workspace");
    const outside = join(root, "outside");
    await mkdir(join(workspace, "candidate"), { recursive: true });
    await mkdir(join(outside, "candidate"), { recursive: true });
    await symlink(outside, join(workspace, "linked-parent"), "dir");
    await symlink(
      join(outside, "candidate"),
      join(workspace, "linked-candidate"),
      "dir",
    );
    const ports = {};
    const adapter = await connectionAdapter(
      { ...config, repositoryRoot: workspace },
      { workflowPorts: () => ports },
    );
    const request = {
      repoRoot: workspace,
      reproduction: "PARTNER_OWNED",
      candidateDir: "candidate",
    };
    await expect(
      adapter.createWorkflowContext("prepare-contribution", request),
    ).resolves.toMatchObject({ ports });
    for (const candidateDir of ["linked-candidate", "linked-parent/candidate"])
      await expect(
        adapter.createWorkflowContext("prepare-contribution", {
          ...request,
          candidateDir,
        }),
      ).rejects.toThrow("partner-owned workspace");
  });
});

describe("optional starter installation", () => {
  it("dry-runs all eight exact assets without service calls or approvals", async () => {
    const { aws, dependencies } = fixture();
    const approve = vi.fn();
    const result = await installSamples(
      config,
      { dryRun: true },
      {
        ...dependencies,
        requestApproval: approve,
      },
    );
    expect(result.preview.assets).toHaveLength(8);
    expect(result.awsWrites).toBe(false);
    expect(approve).not.toHaveBeenCalled();
    expect(aws.submit).not.toHaveBeenCalled();
  });
  it("submits the exact approved portfolio without curator approval", async () => {
    const { aws, dependencies } = fixture();
    const approve = vi.fn(async () => true); // Simulated test approval only.
    const result = await installSamples(
      config,
      {},
      { ...dependencies, requestApproval: approve },
    );
    expect(approve).toHaveBeenCalledTimes(1);
    expect(aws.submit).toHaveBeenCalledTimes(8);
    expect(
      result.completed.every((asset) => asset.status === "PENDING_APPROVAL"),
    ).toBe(true);
    expect(aws.approve).not.toHaveBeenCalled();
  });
  it("stops on declined approval or a portfolio changed during approval", async () => {
    const { aws, dependencies } = fixture();
    await expect(
      installSamples(
        config,
        {},
        { ...dependencies, requestApproval: async () => false },
      ),
    ).rejects.toThrow("Nothing was submitted");
    let calls = 0;
    await expect(
      installSamples(
        config,
        {},
        {
          ...dependencies,
          prepare: async () => (++calls === 1 ? assets : assets.slice(1)),
          requestApproval: async () => true,
        },
      ),
    ).rejects.toThrow("changed during approval");
    expect(aws.submit).not.toHaveBeenCalled();
  });
  it("preserves actual completed stages and does not claim cross-service rollback", async () => {
    const { aws, dependencies } = fixture();
    aws.submit
      .mockResolvedValueOnce({ status: "PENDING_APPROVAL" })
      .mockRejectedValue(new Error("synthetic failure with private details"));
    const error = await installSamples(
      config,
      {},
      { ...dependencies, requestApproval: async () => true },
    ).catch((value) => value);
    expect(error.completed).toEqual([
      { assetRef: assets[0].assetRef, status: "PENDING_APPROVAL" },
    ]);
    expect(error.message).toContain("No cross-service rollback");
    expect(error.message).not.toContain("private details");
    expect(error.failedAsset).toBe(assets[1].assetRef);
  });
  it("does not seed a customer catalog or allow an unconfigured publisher", async () => {
    for (const input of [
      connection(resolve(".")),
      { ...config, capabilities: ["browse"] },
    ])
      await expect(installSamples(input, { dryRun: true })).rejects.toThrow(
        "partner submit",
      );
  });
});
