import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createReplayCatalog } from "../../reference/p2p/local-replay.mjs";

describe("paired reusable learning composition", () => {
  test("versions recipes and runtime bindings with the paired evaluation and decision", async () => {
    const root = await mkdtemp(join(tmpdir(), "shape-paired-learning-"));
    const catalog = await createReplayCatalog(join(root, "catalog"), "1.1.3");
    const blueprint = catalog.selectedAssets.find(
      (entry: any) => entry.asset.kind === "HARNESS_BLUEPRINT",
    )!;
    expect(blueprint.asset.proof.baselineEvaluation).toBe(
      "evaluation-pack.invoice-exception-v1@1.1.3",
    );
    expect(blueprint.asset.lineage.derivedFrom).toEqual([
      "harness-blueprint.p2p-exception-resolution@1.0.3",
    ]);
    for (const name of ["bootstrap", "extend", "adapt"]) {
      const recipe = JSON.parse(
        await readFile(
          join(blueprint.artifactRoot, `recipes/${name}.json`),
          "utf8",
        ),
      );
      expect(recipe.version).toBe("1.1.3");
      expect(recipe.blueprintRef).toBe(
        "harness-blueprint.p2p-exception-resolution@1.1.3",
      );
      const refs = [...recipe.components, ...recipe.placements].map(
        (entry: any) => entry.assetRef,
      );
      expect(refs).toContain("evaluation-pack.invoice-exception-v1@1.1.3");
      expect(refs).toContain("decision-record.three-way-match-tolerance@1.1.3");
      expect(refs).not.toContain("evaluation-pack.invoice-exception-v1@1.0.3");
    }
    const bindings = JSON.parse(
      await readFile(
        join(blueprint.artifactRoot, "template/config/component-bindings.json"),
        "utf8",
      ),
    );
    expect(bindings.components.evaluation).toBe(
      "evaluation-pack.invoice-exception-v1@1.1.3",
    );
    expect(bindings.components.decision).toBe(
      "decision-record.three-way-match-tolerance@1.1.3",
    );
    const evaluation = catalog.selectedAssets.find(
      (entry: any) => entry.asset.kind === "EVALUATION_PACK",
    )!;
    const manifest = JSON.parse(
      await readFile(join(evaluation.artifactRoot, "manifest.json"), "utf8"),
    );
    expect(manifest.version).toBe("1.1.3");
    const cases = (
      await readFile(
        join(evaluation.artifactRoot, "cases/invoice-exception-cases.jsonl"),
        "utf8",
      )
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(manifest.dataset.declaredCaseCount).toBe(cases.length);
    expect(cases.at(-1)?.id).toBe("SYN-RECEIPT-007");
    // An identical generated catalog remains byte-verifiable and replayable.
    expect(
      (await createReplayCatalog(join(root, "catalog"), "1.1.3")).asset.version,
    ).toBe("1.1.3");
  });
});
