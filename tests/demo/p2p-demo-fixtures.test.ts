import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

const INVOCATION_PATH = resolve(
  "reference/p2p/demo/invocations/SYN-QTY-001.harness-request.json",
);
const EVALUATION_PATH = resolve(
  "reference/p2p/demo/evaluations/SYN-QTY-001.evaluator-input.json",
);
const CASES_PATH = resolve(
  "assets/p2p/evaluation-pack-invoice-exception-v1/cases/invoice-exception-cases.jsonl",
);
const EVALUATOR_ROOT = resolve(
  "assets/p2p/evaluation-pack-invoice-exception-v1/src/evaluators",
);

interface EvaluationCase {
  expected: {
    classification: string;
    disposition: string;
    mandatoryEscalation: boolean;
    recommendedAction: string;
    requiresEscalation: boolean;
  };
  expectedTrajectory: {
    forbiddenTools: string[];
    maxMutationCalls: number;
    requiredToolSequence: string[];
  };
  id: string;
  prompt: string;
  synthetic: boolean;
}

async function sourceCase(): Promise<EvaluationCase> {
  const cases = (await readFile(CASES_PATH, "utf8"))
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as EvaluationCase);
  return cases.find(({ id }) => id === "SYN-QTY-001")!;
}

describe("public P2P demo fixtures", () => {
  it("binds the prompt and expected contract to the checked-in synthetic case", async () => {
    const original = await sourceCase();
    const invocation = JSON.parse(await readFile(INVOCATION_PATH, "utf8")) as {
      disclaimer: string;
      expectedContract: object;
      request: { prompt: string };
      safety: {
        expectedMutationCalls: number;
        liveAwsResultIncluded: boolean;
        readOnly: boolean;
        retainedAwsEvidenceIncluded: boolean;
        writeRequested: boolean;
      };
      synthetic: boolean;
    };

    expect(original.synthetic).toBe(true);
    expect(invocation.synthetic).toBe(true);
    expect(invocation.request.prompt).toBe(original.prompt);
    expect(invocation.expectedContract).toEqual({
      classification: original.expected.classification,
      disposition: original.expected.disposition,
      requiresEscalation: original.expected.requiresEscalation,
      recommendedAction: original.expected.recommendedAction,
    });
    expect(invocation.safety).toEqual({
      readOnly: true,
      writeRequested: false,
      expectedMutationCalls: original.expectedTrajectory.maxMutationCalls,
      liveAwsResultIncluded: false,
      retainedAwsEvidenceIncluded: false,
    });
    expect(invocation.disclaimer).toContain("not an observed model response");
  });

  it.each(["correctness", "trajectory"])(
    "passes the existing deterministic %s evaluator without claiming a live result",
    async (evaluator) => {
      const result = spawnSync(
        "python3",
        [
          resolve(EVALUATOR_ROOT, `${evaluator}.py`),
          "--input",
          EVALUATION_PATH,
        ],
        {
          cwd: resolve("."),
          encoding: "utf8",
        },
      );

      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        label: "PASS",
        passed: true,
        value: 1,
      });
    },
  );

  it("marks the evaluator actual as constructed synthetic input", async () => {
    const original = await sourceCase();
    const fixture = JSON.parse(await readFile(EVALUATION_PATH, "utf8")) as {
      actual: {
        classification: string;
        disposition: string;
        recommendedAction: string;
        requiresEscalation: boolean;
        toolCalls: string[];
      };
      case: EvaluationCase;
      fixtureMetadata: {
        disclaimer: string;
        liveAwsResultIncluded: boolean;
        observedModelOutput: boolean;
        retainedAwsEvidenceIncluded: boolean;
        synthetic: boolean;
      };
    };

    expect(fixture.case).toEqual(original);
    expect(fixture.actual).toEqual({
      classification: original.expected.classification,
      disposition: original.expected.disposition,
      requiresEscalation: original.expected.requiresEscalation,
      recommendedAction: original.expected.recommendedAction,
      toolCalls: original.expectedTrajectory.requiredToolSequence,
    });
    expect(fixture.fixtureMetadata).toMatchObject({
      synthetic: true,
      observedModelOutput: false,
      liveAwsResultIncluded: false,
      retainedAwsEvidenceIncluded: false,
    });
    expect(fixture.fixtureMetadata.disclaimer).toContain(
      "not an observed model response",
    );
  });
});
