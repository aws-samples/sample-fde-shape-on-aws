import {
  mkdir,
  mkdtemp,
  readFile,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  applyActivation,
  canonicalizeJson,
  executeVerifiedProof,
  GateRegistry,
  loadManifest,
  loadShapeSchemas,
  preparePromotion,
  recordAdaptation,
  recoverActivation,
  reportValidatedReuse,
  reportValidatedLineageReuse,
  resolveVerifiedProof,
  sha256Bytes,
  sha256Canonical,
} from "../../packages/core/dist/index.js";
import {
  activateDocumentEngagement,
  createDocumentCatalog,
  prepareDocumentEngagement,
  proveDocumentEngagement,
} from "../../reference/partner-extension/workflow.mjs";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "shape-adoptability-"));
  const catalog = await createDocumentCatalog(join(root, "catalog"));
  const prepared = await prepareDocumentEngagement(
    join(root, "engagement-a"),
    catalog,
  );
  await writeFile(
    join(prepared.repoRoot, "fixture.json"),
    JSON.stringify({ ageDays: 10, expected: "ACCEPT" }),
  );
  return { root, catalog, prepared };
}

describe("partner kernel adoption without core modifications", () => {
  it("recovers a prepared manifest write and can activate again without erasing existing files", async () => {
    const { prepared } = await fixture();
    await activateDocumentEngagement(prepared);
    const manifestPath = join(
      prepared.repoRoot,
      ".shape/activation-manifest.json",
    );
    const journalPath = join(
      prepared.repoRoot,
      `.shape/transactions/${prepared.plan.planId}.json`,
    );
    const manifestBytes = await readFile(manifestPath);
    const journal = JSON.parse(await readFile(journalPath, "utf8"));
    expect(journal.ownedFiles).toContainEqual({
      path: ".shape/activation-manifest.json.tmp",
      digest: sha256Bytes(manifestBytes),
    });
    // Reproduce interruption after the owned temporary was written, before rename.
    await unlink(manifestPath);
    await writeFile(`${manifestPath}.tmp`, manifestBytes);
    await writeFile(
      journalPath,
      JSON.stringify({ ...journal, state: "PREPARED" }),
    );
    const recovery = {
      repoRoot: prepared.repoRoot,
      planId: prepared.plan.planId,
      confirm: true as const,
    };
    await recoverActivation(recovery);
    await recoverActivation(recovery);
    await expect(readFile(`${manifestPath}.tmp`)).rejects.toThrow();
    expect((await loadManifest(prepared.repoRoot)).entries).toEqual([]);
    expect(
      await readFile(join(prepared.repoRoot, "README.md"), "utf8"),
    ).toContain("Existing synthetic");
    await activateDocumentEngagement(prepared);
    expect((await loadManifest(prepared.repoRoot)).entries).toHaveLength(1);
  });

  it("allows explicit review of staged conflicts without overwriting customer-owned files", async () => {
    const { root, catalog } = await fixture();
    const repoRoot = join(root, "existing-conflict");
    await mkdir(join(repoRoot, "document-review"), { recursive: true });
    await writeFile(
      join(repoRoot, "document-review/policy.json"),
      '{"maxAgeDays":14}',
    );
    const prepared = await prepareDocumentEngagement(repoRoot, catalog);
    const result = await activateDocumentEngagement(prepared);
    expect(result.staged.length).toBeGreaterThan(0);
    expect(
      await readFile(join(repoRoot, "document-review/policy.json"), "utf8"),
    ).toBe('{"maxAgeDays":14}');
    await writeFile(
      join(repoRoot, "fixture.json"),
      '{"ageDays":10,"expected":"ACCEPT"}',
    );
    await expect(
      proveDocumentEngagement(prepared, {
        runId: "conflict",
        engagementRef: "eng-local",
      }),
    ).rejects.toMatchObject({ code: "E_NOT_ACTIVATED" });
    const adaptation = await recordAdaptation({
      repoRoot,
      assetRef: prepared.assetRef,
      planId: prepared.plan.planId,
      rationale:
        "Reviewed the staged policy and retained the customer's approved fourteen-day limit.",
      approvedByAlias: "domain-owner",
      approvedAt: "2026-11-15T20:00:00Z",
      scope: "CUSTOMER_LOCAL",
      confirm: true,
      resolveStagedConflicts: true,
    });
    expect(adaptation.stagedConflictsResolved).toBe(true);
    expect(
      (
        await proveDocumentEngagement(prepared, {
          runId: "resolved",
          engagementRef: "eng-local",
          adaptationRef: adaptation.adaptationId,
        })
      ).result,
    ).toBe("PROVEN");
  });

  it("validates a custom promoted version in another engagement with its retained decision", async () => {
    const { root, catalog, prepared } = await fixture();
    await activateDocumentEngagement(prepared);
    const first = await proveDocumentEngagement(prepared, {
      runId: "lineage-a",
      engagementRef: "eng-a",
    });
    const improved = await createDocumentCatalog(
      join(root, "improved-catalog"),
      "1.1.0",
    );
    const next = await prepareDocumentEngagement(
      join(root, "engagement-next"),
      improved,
    );
    await activateDocumentEngagement(next);
    await writeFile(
      join(next.repoRoot, "fixture.json"),
      '{"ageDays":20,"expected":"REVIEW"}',
    );
    const second = await proveDocumentEngagement(next, {
      runId: "lineage-b",
      engagementRef: "eng-b",
    });
    const receipts = [prepared, next].map((entry, index) => ({
      repoRoot: entry.repoRoot,
      assetRef: entry.assetRef,
      planId: entry.plan.planId,
      podAlias: "pod-alpha",
      engagementRef: index ? "eng-b" : "eng-a",
      attestationId: index ? second.attestationId : first.attestationId,
      overlayPaths: ["fixture.json"],
    }));
    const context = {
      engagements: "SIMULATED" as const,
      independentAdoptionVerified: false,
    };
    const report = await reportValidatedLineageReuse(
      receipts,
      [{ sourceAssetRef: prepared.assetRef, promotedAsset: improved.asset }],
      context,
    );
    expect(report.lineages[0]!.validatedReuse).toBe(true);
    expect(
      await readFile(
        join(next.repoRoot, "document-review/DECISION.md"),
        "utf8",
      ),
    ).toContain("Decision:");
    await expect(
      reportValidatedLineageReuse(
        receipts,
        [
          {
            sourceAssetRef: prepared.assetRef,
            promotedAsset: {
              ...improved.asset,
              source: {
                ...improved.asset.source,
                digest: catalog.asset.source.digest,
              },
            },
          },
        ],
        context,
      ),
    ).rejects.toMatchObject({ code: "E_DIGEST_MISMATCH" });
  });

  it("activates a custom asset, records adaptation, proves and reuses it in another engagement", async () => {
    const { root, catalog, prepared } = await fixture();
    await activateDocumentEngagement(prepared);
    await writeFile(
      join(prepared.repoRoot, "document-review/policy.json"),
      '{"maxAgeDays":14}',
    );
    await expect(
      proveDocumentEngagement(prepared, {
        runId: "unapproved",
        engagementRef: "eng-a",
      }),
    ).rejects.toMatchObject({ code: "E_NOT_ACTIVATED" });
    const adaptation = await recordAdaptation({
      repoRoot: prepared.repoRoot,
      assetRef: prepared.assetRef,
      planId: prepared.plan.planId,
      rationale: "Approved fourteen-day freshness for this engagement.",
      approvedByAlias: "domain-owner",
      approvedAt: "2026-11-15T20:00:00Z",
      scope: "CUSTOMER_LOCAL",
      confirm: true,
    });
    const first = await proveDocumentEngagement(prepared, {
      runId: "approved",
      engagementRef: "eng-a",
      adaptationRef: adaptation.adaptationId,
    });
    expect(first.result).toBe("PROVEN");
    const next = await prepareDocumentEngagement(
      join(root, "engagement-b"),
      catalog,
    );
    await activateDocumentEngagement(next);
    await writeFile(
      join(next.repoRoot, "fixture.json"),
      '{"ageDays":12,"expected":"ACCEPT"}',
    );
    const second = await proveDocumentEngagement(next, {
      runId: "next",
      engagementRef: "eng-b",
    });
    const activations = [prepared, next].map((entry, index) => ({
      repoRoot: entry.repoRoot,
      assetRef: entry.assetRef,
      planId: entry.plan.planId,
      podAlias: "pod-alpha",
      engagementRef: index ? "eng-b" : "eng-a",
      attestationId: index ? second.attestationId : first.attestationId,
      overlayPaths: ["fixture.json"],
    }));
    const report = await reportValidatedReuse(activations, {
      engagements: "SIMULATED",
      independentAdoptionVerified: false,
    });
    expect(report.assets[0]!.validatedReuse).toBe(true);
    expect(report.assets[0]!.distinctPods).toBe(1);
    const schemas = await loadShapeSchemas();
    expect(
      schemas.validate("shape.adaptation.v1", adaptation).diagnostics,
    ).toEqual([]);
    expect(
      schemas.validate("shape.proof-attestation.v2", first).diagnostics,
    ).toEqual([]);
    await writeFile(
      join(next.repoRoot, "fixture.json"),
      '{"ageDays":31,"expected":"ACCEPT"}',
    );
    await expect(
      reportValidatedReuse(activations, {
        engagements: "SIMULATED",
        independentAdoptionVerified: false,
      }),
    ).rejects.toMatchObject({ code: "E_NOT_ACTIVATED" });
  });

  it("keeps failure, retained evidence and verified execution distinct", async () => {
    const { prepared } = await fixture();
    await activateDocumentEngagement(prepared);
    await writeFile(
      join(prepared.repoRoot, "fixture.json"),
      '{"ageDays":31,"expected":"ACCEPT"}',
    );
    const failed = await proveDocumentEngagement(prepared, {
      runId: "failed",
      engagementRef: "eng-a",
    });
    expect(failed.result).toBe("NOT_PROVEN");
    const options = {
      repoRoot: prepared.repoRoot,
      assetRef: prepared.assetRef,
      planId: prepared.plan.planId,
      runId: "recorded",
      podAlias: "pod-alpha",
      engagementRef: "eng-a",
      assessedAt: "2026-11-15T20:00:00Z",
      gates: [{ adapterId: "retained", required: true }],
    };
    const recorded = await executeVerifiedProof(
      options,
      new GateRegistry([
        {
          id: "retained",
          version: "1.0.0",
          evidenceMode: "RECORDED",
          async execute() {
            return {
              outcome: "PASS",
              evidence: Buffer.from("retained record"),
            };
          },
        },
      ]),
    );
    expect(recorded.result).toBe("NOT_PROVEN");
    await expect(
      executeVerifiedProof(
        { ...options, gates: [{ adapterId: "retained", required: false }] },
        new GateRegistry([
          {
            id: "retained",
            version: "1.0.0",
            evidenceMode: "RECORDED",
            async execute() {
              return {
                outcome: "PASS",
                evidence: Buffer.from("retained record"),
              };
            },
          },
        ]),
      ),
    ).rejects.toMatchObject({ code: "E_SCHEMA_INVALID" });
    const evidence = recorded.checks[0]!.evidenceRef.slice(7);
    await writeFile(
      join(prepared.repoRoot, `.shape/evidence/${evidence}.bin`),
      "tampered",
    );
    await expect(
      resolveVerifiedProof(prepared.repoRoot, recorded.attestationId),
    ).rejects.toMatchObject({ code: "E_DIGEST_MISMATCH" });
  });

  it("requires fresh proof after an approved adaptation is changed again", async () => {
    const { prepared } = await fixture();
    await activateDocumentEngagement(prepared);
    await writeFile(
      join(prepared.repoRoot, "document-review/policy.json"),
      '{"maxAgeDays":14}',
    );
    const adaptation = await recordAdaptation({
      repoRoot: prepared.repoRoot,
      assetRef: prepared.assetRef,
      planId: prepared.plan.planId,
      rationale: "Approved fourteen-day freshness for this engagement.",
      approvedByAlias: "owner",
      approvedAt: "2026-11-15T20:00:00Z",
      scope: "CUSTOMER_LOCAL",
      confirm: true,
    });
    await writeFile(
      join(prepared.repoRoot, "document-review/policy.json"),
      '{"maxAgeDays":60}',
    );
    await expect(
      proveDocumentEngagement(prepared, {
        runId: "stale",
        engagementRef: "eng-a",
        adaptationRef: adaptation.adaptationId,
      }),
    ).rejects.toMatchObject({ code: "E_DIGEST_MISMATCH" });
  });

  it("prevalidates every source before writing and rejects symlink destinations", async () => {
    const { root, prepared } = await fixture();
    await unlink(join(prepared.selectedAssets[0]!.artifactRoot, "policy.json"));
    await expect(activateDocumentEngagement(prepared)).rejects.toThrow();
    expect((await loadManifest(prepared.repoRoot)).entries).toHaveLength(0);
    await expect(
      readFile(join(prepared.repoRoot, "document-review/DECISION.md")),
    ).rejects.toThrow();
    const other = await fixture();
    const outside = join(root, "outside");
    await mkdir(outside);
    await symlink(outside, join(other.prepared.repoRoot, "document-review"));
    await expect(
      activateDocumentEngagement(other.prepared),
    ).rejects.toMatchObject({ code: "E_INVALID_PATH" });
    await expect(readFile(join(outside, "DECISION.md"))).rejects.toThrow();
  });

  it("prepares only separate synthetic learning with exact new version and rationale", async () => {
    const { root, catalog, prepared } = await fixture();
    await activateDocumentEngagement(prepared);
    const learned = await createDocumentCatalog(
      join(root, "synthetic-reproduction"),
      "1.1.0",
    );
    const candidate = await preparePromotion({
      repoRoot: prepared.repoRoot,
      candidateDir: ".shape/promotion/document-policy",
      asset: catalog.asset,
      proposedVersion: "1.1.0",
      sourcePaths: ["policy.json", "DECISION.md"],
      preparedAt: "2026-11-15T20:00:00Z",
      preparedByAlias: "partner-curator",
      reproduction: "SYNTHETIC",
      syntheticRoot: learned.artifactRoot,
      scope: "REUSABLE",
    });
    expect(candidate.files.map((file) => file.path)).toEqual([
      "DECISION.md",
      "policy.json",
    ]);
    expect(candidate.proposedVersion).toBe("1.1.0");
    const quarantined = structuredClone(prepared);
    quarantined.selectedAssets[0]!.asset.publicationState = "QUARANTINED";
    await expect(
      applyActivation({
        ...quarantined,
        confirm: true,
        activatedAt: "2026-11-15T20:00:00Z",
        actorAlias: "owner",
        executionMode: "AUTOMATION",
      }),
    ).rejects.toMatchObject({ code: "E_SCHEMA_INVALID" });
  });

  it("recovers only owned writes and preserves modified material", async () => {
    const { prepared } = await fixture();
    await mkdir(join(prepared.repoRoot, ".shape/transactions"), {
      recursive: true,
    });
    await writeFile(join(prepared.repoRoot, "owned.txt"), "original");
    const path = join(
      prepared.repoRoot,
      ".shape/transactions/interrupted.json",
    );
    await writeFile(
      path,
      JSON.stringify({
        planId: "interrupted",
        state: "PREPARED",
        ownedFiles: [
          { path: "owned.txt", digest: sha256Canonical("not-the-file-digest") },
        ],
      }),
    );
    await expect(
      recoverActivation({
        repoRoot: prepared.repoRoot,
        planId: "interrupted",
        confirm: true,
      }),
    ).rejects.toMatchObject({ code: "E_CONFLICT" });
    expect(await readFile(join(prepared.repoRoot, "owned.txt"), "utf8")).toBe(
      "original",
    );
    expect(
      canonicalizeJson(await loadManifest(prepared.repoRoot)),
    ).not.toContain("interrupted");
  });
});
