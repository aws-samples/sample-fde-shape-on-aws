import filesystem from "node:fs/promises";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  unlink,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  applyActivation,
  checkUpstream,
  loadManifest,
  recoverActivation,
  sha256Bytes,
  verifySelectedBindings,
} from "../../packages/core/dist/index.js";
import {
  activateDocumentEngagement,
  createDocumentCatalog,
  prepareDocumentEngagement,
} from "../../reference/partner-extension/workflow.mjs";

describe("reviewed activation integrity regressions", () => {
  it("preserves the original failure and owned files when the commit state cannot be read", async () => {
    const root = await mkdtemp(join(tmpdir(), "shape-recovery-review-"));
    const catalog = await createDocumentCatalog(join(root, "catalog"));
    const prepared = await prepareDocumentEngagement(
      join(root, "customer"),
      catalog,
    );
    const manifestPath = join(
      prepared.repoRoot,
      ".shape/activation-manifest.json",
    );
    const original = filesystem.copyFile;
    const initiatingFailure = new Error("Synthetic second-copy failure.");
    let copies = 0;
    let observed: unknown;
    try {
      filesystem.copyFile = async (...args) => {
        if (++copies === 2) {
          await writeFile(manifestPath, "{ corrupt synthetic manifest");
          throw initiatingFailure;
        }
        return original(...args);
      };
      syncBuiltinESMExports();
      try {
        await applyActivation({
          ...prepared,
          confirm: true,
          activatedAt: "2026-12-09T00:00:00Z",
          actorAlias: "review-operator",
          executionMode: "AUTOMATION",
        });
      } catch (error) {
        observed = error;
      }
    } finally {
      filesystem.copyFile = original;
      syncBuiltinESMExports();
    }
    expect(observed).toBeInstanceOf(AggregateError);
    expect((observed as AggregateError).cause).toBe(initiatingFailure);
    expect((observed as AggregateError).errors[0]).toBe(initiatingFailure);
    expect((observed as Error).message).toContain(
      "Synthetic second-copy failure.",
    );
    expect((observed as Error).message).toContain("explicit recovery");
    const journalPath = join(
      prepared.repoRoot,
      `.shape/transactions/${prepared.plan.planId}.json`,
    );
    const journal = JSON.parse(await readFile(journalPath, "utf8"));
    expect(journal.state).toBe("PREPARED");
    const first = prepared.plan.actions.find(
      (action) => action.classification === "ADD_NEW",
    )!;
    expect(
      await readFile(join(prepared.repoRoot, first.targetPath)),
    ).toBeTruthy();
    await expect(
      readFile(join(prepared.repoRoot, ".shape/activation.lock")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    // Recovery must also fail closed while the commit state is unknown.
    await expect(
      recoverActivation({
        repoRoot: prepared.repoRoot,
        planId: prepared.plan.planId,
        confirm: true,
      }),
    ).rejects.toThrow();
    expect(
      await readFile(join(prepared.repoRoot, first.targetPath)),
    ).toBeTruthy();
    await unlink(manifestPath);
    await recoverActivation({
      repoRoot: prepared.repoRoot,
      planId: prepared.plan.planId,
      confirm: true,
    });
    await expect(
      readFile(join(prepared.repoRoot, first.targetPath)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rolls back only the current reapplication and recovers its interrupted writes", async () => {
    const root = await mkdtemp(join(tmpdir(), "shape-reapply-review-"));
    const catalog = await createDocumentCatalog(join(root, "catalog"));
    const prepared = await prepareDocumentEngagement(
      join(root, "customer"),
      catalog,
    );
    await activateDocumentEngagement(prepared);
    const journalPath = join(
      prepared.repoRoot,
      `.shape/transactions/${prepared.plan.planId}.json`,
    );
    const firstJournal = JSON.parse(await readFile(journalPath, "utf8"));
    expect(firstJournal.manifestEntryCountBefore).toBe(0);
    // A fresh manifest commit is durable even if the journal update is
    // interrupted immediately afterward.
    await writeFile(
      journalPath,
      JSON.stringify({ ...firstJournal, state: "PREPARED" }),
    );
    await recoverActivation({
      repoRoot: prepared.repoRoot,
      planId: prepared.plan.planId,
      confirm: true,
    });
    expect(JSON.parse(await readFile(journalPath, "utf8")).state).toBe(
      "COMMITTED",
    );
    const manifestBefore = await loadManifest(prepared.repoRoot);
    const actions = prepared.plan.actions.filter(
      (action) => action.classification === "ADD_NEW",
    );
    expect(actions.length).toBeGreaterThanOrEqual(2);
    for (const action of actions.slice(0, 2))
      await unlink(join(prepared.repoRoot, action.targetPath));
    const original = filesystem.copyFile;
    let copies = 0;
    try {
      filesystem.copyFile = async (...args) => {
        if (++copies === 2) throw new Error("Synthetic second-copy failure.");
        return original(...args);
      };
      syncBuiltinESMExports();
      await expect(
        applyActivation({
          ...prepared,
          confirm: true,
          activatedAt: "2026-12-01T00:00:00Z",
          actorAlias: "review-operator",
          executionMode: "AUTOMATION",
        }),
      ).rejects.toThrow("Synthetic second-copy failure.");
    } finally {
      filesystem.copyFile = original;
      syncBuiltinESMExports();
    }
    const first = join(prepared.repoRoot, actions[0]!.targetPath);
    await expect(readFile(first)).rejects.toThrow();
    expect(JSON.parse(await readFile(journalPath, "utf8")).state).toBe(
      "ROLLED_BACK",
    );
    expect((await loadManifest(prepared.repoRoot)).entries).toEqual(
      manifestBefore.entries,
    );

    // Simulate interruption after this invocation's first owned write, while
    // retaining the previous committed manifest for the same plan.
    const bytes = Buffer.from("synthetic interrupted reapplication");
    await writeFile(first, bytes);
    await writeFile(
      journalPath,
      JSON.stringify({
        planId: prepared.plan.planId,
        state: "PREPARED",
        manifestEntryCountBefore: manifestBefore.entries.length,
        ownedFiles: [
          { path: actions[0]!.targetPath, digest: sha256Bytes(bytes) },
        ],
      }),
    );
    await recoverActivation({
      repoRoot: prepared.repoRoot,
      planId: prepared.plan.planId,
      confirm: true,
    });
    await expect(readFile(first)).rejects.toThrow();
    expect((await loadManifest(prepared.repoRoot)).entries).toEqual(
      manifestBefore.entries,
    );

    await activateDocumentEngagement(prepared);
    const committedJournal = JSON.parse(await readFile(journalPath, "utf8"));
    expect(committedJournal.manifestEntryCountBefore).toBe(
      manifestBefore.entries.length,
    );
    // A successfully committed reapplication may reuse the existing manifest.
    await recoverActivation({
      repoRoot: prepared.repoRoot,
      planId: prepared.plan.planId,
      confirm: true,
    });
    expect(await readFile(first, "utf8")).not.toBe("");
    expect(JSON.parse(await readFile(journalPath, "utf8")).state).toBe(
      "COMMITTED",
    );
  });

  it("rejects an upstream manifest entry without activated paths", async () => {
    const root = await mkdtemp(join(tmpdir(), "shape-upstream-review-"));
    const catalog = await createDocumentCatalog(join(root, "catalog"));
    const prepared = await prepareDocumentEngagement(
      join(root, "customer"),
      catalog,
    );
    await activateDocumentEngagement(prepared);
    const manifest = await loadManifest(prepared.repoRoot);
    manifest.entries[0]!.targetPaths = [];
    await writeFile(
      join(prepared.repoRoot, ".shape/activation-manifest.json"),
      JSON.stringify(manifest),
    );
    await expect(
      checkUpstream({
        repoRoot: prepared.repoRoot,
        currentAssets: [],
      }),
    ).rejects.toMatchObject({ code: "E_SCHEMA_INVALID" });
  });

  it("rejects matching source and runtime edits against the original activation digest", async () => {
    const root = await mkdtemp(join(tmpdir(), "shape-binding-review-"));
    const catalog = await createDocumentCatalog(join(root, "catalog"));
    const prepared = await prepareDocumentEngagement(
      join(root, "customer"),
      catalog,
    );
    await activateDocumentEngagement(prepared);
    const runtimeRoot = join(root, "runtime");
    await cp(
      join(prepared.repoRoot, "document-review"),
      join(runtimeRoot, "document-review"),
      { recursive: true },
    );
    const options = {
      repoRoot: prepared.repoRoot,
      runtimeRoot,
      planId: prepared.plan.planId,
      assetRefs: [prepared.assetRef],
      adapterId: "document-runtime",
      adapterVersion: "1.0.0",
    };
    expect((await verifySelectedBindings(options)).bindings).toHaveLength(1);

    for (const directory of [prepared.repoRoot, runtimeRoot])
      await writeFile(
        join(directory, "document-review/policy.json"),
        '{"maxAgeDays":999}',
      );
    expect((await loadManifest(prepared.repoRoot)).entries[0]!.state).toBe(
      "UNCHANGED",
    );
    await expect(verifySelectedBindings(options)).rejects.toMatchObject({
      code: "E_DIGEST_MISMATCH",
    });
  });

  it("stages a forced changed source instead of reusing stale customer bytes and can recover it", async () => {
    const root = await mkdtemp(join(tmpdir(), "shape-forced-reuse-review-"));
    const catalog = await createDocumentCatalog(join(root, "catalog"));
    const repoRoot = join(root, "customer");
    await mkdir(repoRoot);
    await cp(catalog.artifactRoot, join(repoRoot, "document-review"), {
      recursive: true,
    });
    const prepared = await prepareDocumentEngagement(repoRoot, catalog);
    expect(
      prepared.plan.actions.every(
        (action: { classification: string }) =>
          action.classification === "REUSE_EXISTING",
      ),
    ).toBe(true);
    const original = await readFile(
      join(repoRoot, "document-review/policy.json"),
      "utf8",
    );
    await writeFile(
      join(catalog.artifactRoot, "policy.json"),
      '{"maxAgeDays":14}',
    );
    const result = await applyActivation({
      ...prepared,
      confirm: true,
      activatedAt: "2026-12-01T00:00:00Z",
      actorAlias: "review-operator",
      executionMode: "INTERACTIVE",
      force: {
        interactive: true,
        reason: "Operator explicitly reviewed the changed synthetic policy.",
      },
    });
    expect(result.staged).toHaveLength(1);
    expect(await readFile(join(repoRoot, result.staged[0]!), "utf8")).toBe(
      '{"maxAgeDays":14}',
    );
    expect(
      await readFile(join(repoRoot, "document-review/policy.json"), "utf8"),
    ).toBe(original);
    const journalPath = join(
      repoRoot,
      `.shape/transactions/${prepared.plan.planId}.json`,
    );
    const journal = JSON.parse(await readFile(journalPath, "utf8"));
    expect(journal.ownedFiles).toContainEqual({
      path: result.staged[0],
      digest: expect.stringMatching(/^sha256:/),
    });
    await unlink(join(repoRoot, ".shape/activation-manifest.json"));
    await writeFile(
      journalPath,
      JSON.stringify({ ...journal, state: "PREPARED" }),
    );
    await recoverActivation({
      repoRoot,
      planId: prepared.plan.planId,
      confirm: true,
    });
    await expect(readFile(join(repoRoot, result.staged[0]!))).rejects.toThrow();
    expect(
      await readFile(join(repoRoot, "document-review/policy.json"), "utf8"),
    ).toBe(original);
  });
});
