import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  canonicalizeJson,
  preparePortfolio,
  sha256Bytes,
  UUID_NAMESPACE_URL,
  uuidV5,
} from "../../packages/core/dist/index.js";
import { prepareP2PEvaluationPromotion } from "../../scripts/prepare-p2p-evaluation-promotion.mjs";

vi.mock("../../packages/core/dist/index.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../packages/core/dist/index.js")>();
  return { ...actual, preparePortfolio: vi.fn(actual.preparePortfolio) };
});

async function workspace(result: "NOT_PROVEN" | "PROVEN" = "PROVEN") {
  const root = await mkdtemp(join(tmpdir(), "shape-promotion-demo-"));
  const customer = join(root, "customer-repository");
  await mkdir(join(customer, ".shape/proofs"), { recursive: true });
  await mkdir(join(root, "evidence"), { recursive: true });
  await writeFile(
    join(customer, "customer-only.txt"),
    "This customer-local marker must never enter a promotion candidate.\n",
  );
  const body = {
    schemaVersion: "shape.proof-attestation.v1" as const,
    assetRef: "evaluation-pack.invoice-exception-v1@1.0.3",
    planId: uuidV5("promotion-plan", UUID_NAMESPACE_URL),
    manifestRef: sha256Bytes("manifest"),
    podAlias: "pod-alpha",
    engagementRef: "eng-demo0001",
    assessedAt: "2026-09-27T20:00:00Z",
    result,
    eligibleForPartnerEvidence: result === "PROVEN",
    checks: [
      {
        checkId: "evaluation-gate",
        checkType: "EVALUATION" as const,
        required: true,
        outcome: result === "PROVEN" ? ("PASS" as const) : ("FAIL" as const),
        evidenceRef: sha256Bytes("evidence"),
      },
    ],
    integrity: { overrideUsed: false },
    evidenceBoundary: {
      rawEvidenceIncluded: false as const,
      customerIdentifiersIncluded: false as const,
      promptsIncluded: false as const,
      tracesIncluded: false as const,
    },
  };
  const attestation = {
    attestationId: uuidV5(canonicalizeJson(body), UUID_NAMESPACE_URL),
    ...body,
  };
  const serialized = `${canonicalizeJson(attestation)}\n`;
  await writeFile(
    join(customer, ".shape/proofs", `${attestation.attestationId}.json`),
    serialized,
  );
  await writeFile(join(root, "evidence/proof-attestation.json"), serialized);
  return root;
}

describe("P2P evaluation enrichment", () => {
  it("creates a separate synthetic 1.1.3 pack after a proven activation", async () => {
    const root = await workspace();
    const result = await prepareP2PEvaluationPromotion({
      workspace: root,
      preparedAt: "2026-09-27T21:00:00Z",
      preparedByAlias: "partner-builder",
    });

    expect(result.summary).toMatchObject({
      proposedAssetRef: "evaluation-pack.invoice-exception-v1@1.1.3",
      syntheticRegressionCaseId: "SYN-RECEIPT-007",
      generatedCaseCount: 34,
      customerFilesCopied: false,
    });
    const cases = await readFile(
      join(
        root,
        "synthetic-reproduction/evaluation-pack-invoice-exception-v1/cases/invoice-exception-cases.jsonl",
      ),
      "utf8",
    );
    expect(cases).toContain('"id":"SYN-RECEIPT-007"');
    const candidateRoot = join(
      root,
      "customer-repository/.shape/promotion/evaluation-pack-v1-1",
    );
    expect(await readdir(candidateRoot)).toContain("candidate.json");
    expect(
      await readFile(
        join(root, "customer-repository/customer-only.txt"),
        "utf8",
      ),
    ).toContain("customer-local marker");
    expect(await readdir(join(candidateRoot, "cases"))).toContain(
      "invoice-exception-cases.jsonl",
    );
    expect(
      await readFile(
        join(candidateRoot, "cases/invoice-exception-cases.jsonl"),
        "utf8",
      ),
    ).not.toContain("customer-local marker");
  });

  it("refuses enrichment when the exact source pack is not proven", async () => {
    const root = await workspace("NOT_PROVEN");
    await expect(
      prepareP2PEvaluationPromotion({
        workspace: root,
        preparedAt: "2026-09-27T21:00:00Z",
        preparedByAlias: "partner-builder",
      }),
    ).rejects.toThrow(/requires a PROVEN attestation/);
  });

  it.each(["file", "directory", "broken"] as const)(
    "rejects a %s symlink before preparing a promotion candidate",
    async (kind) => {
      const root = await workspace();
      const target = join(root, "outside-synthetic-pack");
      if (kind === "directory") {
        await mkdir(target);
        await writeFile(join(target, "outside.txt"), "not promotion input");
      } else if (kind === "file") {
        await writeFile(target, "not promotion input");
      }
      const actual = await vi.importActual<
        typeof import("../../packages/core/dist/index.js")
      >("../../packages/core/dist/index.js");
      // Inject after the independent bundler guard to exercise this script's walker.
      vi.mocked(preparePortfolio).mockImplementationOnce(async (...args) => {
        const prepared = await actual.preparePortfolio(...args);
        await symlink(
          target,
          join(
            root,
            "synthetic-reproduction/evaluation-pack-invoice-exception-v1/linked-source",
          ),
          kind === "directory" ? "dir" : "file",
        );
        return prepared;
      });

      await expect(
        prepareP2PEvaluationPromotion({
          workspace: root,
          preparedAt: "2026-09-27T21:00:00Z",
          preparedByAlias: "partner-builder",
        }),
      ).rejects.toThrow("Synthetic promotion input cannot contain symlinks.");
      await expect(
        readFile(
          join(
            root,
            "customer-repository/.shape/promotion/evaluation-pack-v1-1/candidate.json",
          ),
        ),
      ).rejects.toMatchObject({ code: "ENOENT" });
    },
  );
});
