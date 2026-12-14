import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  formatP2PSecondPodSummary,
  runP2PSecondPod,
  type P2PSecondPodEngagementOptions,
} from "../../scripts/run-p2p-second-pod.mjs";

async function promotionWorkspace(overrides: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "shape-second-pod-"));
  const rediscoveryRoot = join(
    root,
    "synthetic-reproduction/rediscovery-portfolio",
  );
  await mkdir(join(root, "evidence"), { recursive: true });
  await mkdir(rediscoveryRoot, { recursive: true });
  await writeFile(join(rediscoveryRoot, "portfolio.json"), "{}\n");
  await writeFile(join(rediscoveryRoot, "selection.json"), "{}\n");
  await writeFile(
    join(root, "evidence/promotion-preparation.json"),
    `${JSON.stringify({
      schemaVersion: "shape.p2p-promotion-preparation.v1",
      proposedAssetRef: "evaluation-pack.invoice-exception-v1@1.1.1",
      reproduction: "SYNTHETIC",
      customerFilesCopied: false,
      customerIdentifiersIncluded: false,
      rawCustomerEvidenceIncluded: false,
      rediscoveryPortfolio:
        "synthetic-reproduction/rediscovery-portfolio/portfolio.json",
      rediscoverySelection:
        "synthetic-reproduction/rediscovery-portfolio/selection.json",
      ...overrides,
    })}\n`,
  );
  return root;
}

describe("P2P second-pod convenience command", () => {
  it("delegates generated rediscovery inputs with second-pod defaults", async () => {
    const promotionRoot = await promotionWorkspace();
    const secondWorkspace = join(promotionRoot, "second-pod");
    const prepareEngagement = vi.fn(
      async (_options: P2PSecondPodEngagementOptions) => ({
        selectedAssetCount: 8,
        mcpMatchedAssetCount: 8,
        lifecycleEventCount: 17,
        applyResult: {
          written: ["one", "two"],
          staged: ["conflict"],
        },
      }),
    );

    const summary = await runP2PSecondPod({
      promotionWorkspace: promotionRoot,
      workspace: secondWorkspace,
      activatedAt: "2026-09-27T22:05:00Z",
      discoveredAt: "2026-09-27T22:00:00Z",
      fetchedAt: "2026-09-27T22:01:00Z",
      artifactReaderExternalId: "not-emitted",
      prepareEngagement,
    });

    expect(prepareEngagement).toHaveBeenCalledOnce();
    expect(prepareEngagement).toHaveBeenCalledWith(
      expect.objectContaining({
        portfolio: resolve(
          promotionRoot,
          "synthetic-reproduction/rediscovery-portfolio/portfolio.json",
        ),
        selection: resolve(
          promotionRoot,
          "synthetic-reproduction/rediscovery-portfolio/selection.json",
        ),
        workspace: expect.stringMatching(
          new RegExp(
            `^${secondWorkspace.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.tmp-`,
          ),
        ),
        activatedAt: "2026-09-27T22:05:00Z",
        discoveredAt: "2026-09-27T22:00:00Z",
        fetchedAt: "2026-09-27T22:01:00Z",
        podAlias: "pod-beta",
        engagementRef: "eng-demo0002",
      }),
    );
    expect(summary).toEqual({
      schemaVersion: "shape.p2p-second-pod-summary.v1",
      status: "PREPARED",
      proposedAssetRef: "evaluation-pack.invoice-exception-v1@1.1.1",
      podAlias: "pod-beta",
      engagementRef: "eng-demo0002",
      discoveredAt: "2026-09-27T22:00:00Z",
      fetchedAt: "2026-09-27T22:01:00Z",
      activatedAt: "2026-09-27T22:05:00Z",
      selectedAssetCount: 8,
      mcpMatchedAssetCount: 8,
      writtenFileCount: 2,
      stagedFileCount: 1,
      overwrittenFileCount: 0,
      lifecycleEventCount: 17,
      exactVersionAndDigestVerified: true,
      activationApplied: true,
      registryDiscoverySource: "SHAPE_MCP",
      customerIdentifiersIncluded: false,
      rawCustomerEvidenceIncluded: false,
    });
    const output = formatP2PSecondPodSummary(summary);
    expect(output).not.toContain(promotionRoot);
    expect(output).not.toContain(secondWorkspace);
    expect(output).not.toContain("not-emitted");
    expect(
      JSON.parse(
        await readFile(
          join(secondWorkspace, "evidence/second-pod-summary.json"),
          "utf8",
        ),
      ),
    ).toEqual(summary);
  });

  it("requires an explicit fixed activation timestamp", async () => {
    const promotionRoot = await promotionWorkspace();
    const prepareEngagement = vi.fn();

    await expect(
      runP2PSecondPod({
        promotionWorkspace: promotionRoot,
        activatedAt: "",
        discoveredAt: "2026-09-27T22:00:00Z",
        fetchedAt: "2026-09-27T22:01:00Z",
        prepareEngagement,
      }),
    ).rejects.toThrow(/fixed UTC timestamp/);
    await expect(
      runP2PSecondPod({
        promotionWorkspace: promotionRoot,
        activatedAt: "now",
        discoveredAt: "2026-09-27T22:00:00Z",
        fetchedAt: "2026-09-27T22:01:00Z",
        prepareEngagement,
      }),
    ).rejects.toThrow(/fixed ISO 8601 UTC timestamp/);
    expect(prepareEngagement).not.toHaveBeenCalled();
  });

  it("requires actual discovery and fetch timestamps instead of inventing them", async () => {
    for (const field of ["discoveredAt", "fetchedAt"] as const) {
      const options = {
        promotionWorkspace: "unused",
        activatedAt: "2026-09-27T22:05:00Z",
        discoveredAt: "2026-09-27T22:00:00Z",
        fetchedAt: "2026-09-27T22:01:00Z",
        [field]: undefined,
      };
      await expect(
        runP2PSecondPod(
          options as unknown as Parameters<typeof runP2PSecondPod>[0],
        ),
      ).rejects.toThrow(
        field === "discoveredAt" ? "--discovered-at" : "--fetched-at",
      );
    }
  });

  it("requires strictly ordered discovery, fetch, and activation timestamps", async () => {
    const promotionRoot = await promotionWorkspace();
    const prepareEngagement = vi.fn();

    await expect(
      runP2PSecondPod({
        promotionWorkspace: promotionRoot,
        discoveredAt: "2026-09-27T22:01:00Z",
        fetchedAt: "2026-09-27T22:01:00Z",
        activatedAt: "2026-09-27T22:05:00Z",
        prepareEngagement,
      }),
    ).rejects.toThrow(/strictly ordered/);
    expect(prepareEngagement).not.toHaveBeenCalled();
  });

  it("removes a failed transaction and does not expose a partial workspace", async () => {
    const promotionRoot = await promotionWorkspace();
    const secondWorkspace = join(promotionRoot, "failed-second-pod");
    const prepareEngagement = vi.fn(async (options) => {
      await mkdir(options.workspace, { recursive: true });
      await writeFile(join(options.workspace, "partial.txt"), "partial\n");
      throw new Error("simulated preparation failure");
    });

    await expect(
      runP2PSecondPod({
        promotionWorkspace: promotionRoot,
        workspace: secondWorkspace,
        discoveredAt: "2026-09-27T22:00:00Z",
        fetchedAt: "2026-09-27T22:01:00Z",
        activatedAt: "2026-09-27T22:05:00Z",
        prepareEngagement,
      }),
    ).rejects.toThrow(/simulated preparation failure/);
    await expect(
      readFile(join(secondWorkspace, "partial.txt")),
    ).rejects.toThrow();
  });

  it("rejects generated rediscovery paths outside the promotion workspace", async () => {
    const promotionRoot = await promotionWorkspace({
      rediscoverySelection: "../selection.json",
    });
    const prepareEngagement = vi.fn();

    await expect(
      runP2PSecondPod({
        promotionWorkspace: promotionRoot,
        discoveredAt: "2026-09-27T22:00:00Z",
        fetchedAt: "2026-09-27T22:01:00Z",
        activatedAt: "2026-09-27T22:05:00Z",
        prepareEngagement,
      }),
    ).rejects.toThrow(/must remain inside the promotion workspace/);
    expect(prepareEngagement).not.toHaveBeenCalled();
  });
});
