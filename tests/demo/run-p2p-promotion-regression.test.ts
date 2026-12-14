import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  canonicalizeJson,
  sha256Bytes,
  UUID_NAMESPACE_URL,
  uuidV5,
} from "../../packages/core/dist/index.js";
import { prepareP2PEvaluationPromotion } from "../../scripts/prepare-p2p-evaluation-promotion.mjs";
import { runP2PPromotionRegression } from "../../scripts/run-p2p-promotion-regression.mjs";

async function preparedWorkspace() {
  const root = await mkdtemp(join(tmpdir(), "shape-regression-gate-"));
  const proofRoot = join(root, "customer-repository/.shape/proofs");
  await mkdir(proofRoot, { recursive: true });
  await mkdir(join(root, "evidence"), { recursive: true });
  const body = {
    schemaVersion: "shape.proof-attestation.v1" as const,
    assetRef: "evaluation-pack.invoice-exception-v1@1.0.1",
    planId: uuidV5("regression-plan", UUID_NAMESPACE_URL),
    manifestRef: sha256Bytes("manifest"),
    podAlias: "pod-alpha",
    engagementRef: "eng-demo0001",
    assessedAt: "2026-09-27T20:00:00Z",
    result: "PROVEN" as const,
    eligibleForPartnerEvidence: true,
    checks: [
      {
        checkId: "evaluation-gate",
        checkType: "EVALUATION" as const,
        required: true,
        outcome: "PASS" as const,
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
  const proof = {
    attestationId: uuidV5(canonicalizeJson(body), UUID_NAMESPACE_URL),
    ...body,
  };
  const serialized = `${canonicalizeJson(proof)}\n`;
  await writeFile(join(proofRoot, `${proof.attestationId}.json`), serialized);
  await writeFile(join(root, "evidence/proof-attestation.json"), serialized);
  await prepareP2PEvaluationPromotion({
    workspace: root,
    preparedAt: "2026-09-27T21:00:00Z",
    preparedByAlias: "partner-builder",
  });
  return root;
}

describe("P2P promotion regression gate", () => {
  it("binds two passing deterministic evaluators to exact candidate bytes", async () => {
    const root = await preparedWorkspace();
    const runEvaluator = vi.fn(({ entrypoint }: { entrypoint: string }) => ({
      exitCode: 0,
      output: {
        schemaVersion: "shape.local-evaluator-result.v1",
        evaluator: entrypoint.includes("correctness")
          ? "correctness"
          : "trajectory_tool_use",
        value: 1,
        label: "PASS",
        passed: true,
      },
    }));

    const summary = await runP2PPromotionRegression({
      workspace: root,
      runEvaluator,
    });

    expect(summary).toMatchObject({
      assetRef: "evaluation-pack.invoice-exception-v1@1.1.1",
      caseId: "SYN-RECEIPT-007",
      execution: "DETERMINISTIC_ORACLE_SELF_TEST",
      observedModelOutput: false,
      modelQualityClaimed: false,
      outcome: "PASS",
      customerFilesCopied: false,
    });
    expect(summary.checks).toHaveLength(2);
    expect(runEvaluator).toHaveBeenCalledTimes(2);
    expect(
      JSON.parse(
        await readFile(
          join(root, "evidence/promotion-regression.json"),
          "utf8",
        ),
      ),
    ).toEqual(summary);
  });

  it("executes the exact bundled Python evaluator files", async () => {
    const root = await preparedWorkspace();

    const first = await runP2PPromotionRegression({
      workspace: root,
      python: "python3",
    });
    const second = await runP2PPromotionRegression({
      workspace: root,
      python: "python3",
    });

    expect(second).toEqual(first);
    expect(first.checks).toHaveLength(2);
    expect(first.checks.every((check) => check.contractSatisfied)).toBe(true);
  });

  it("rejects candidate drift before evaluators run", async () => {
    const root = await preparedWorkspace();
    const candidatePath = join(
      root,
      "customer-repository/.shape/promotion/evaluation-pack-v1-1/candidate.json",
    );
    const candidate = JSON.parse(await readFile(candidatePath, "utf8"));
    candidate.files[0].digest = sha256Bytes("changed");
    await writeFile(candidatePath, `${canonicalizeJson(candidate)}\n`);
    const runEvaluator = vi.fn();

    await expect(
      runP2PPromotionRegression({ workspace: root, runEvaluator }),
    ).rejects.toThrow(/candidate ID|reviewed promotion candidate/);
    expect(runEvaluator).not.toHaveBeenCalled();
  });
});
