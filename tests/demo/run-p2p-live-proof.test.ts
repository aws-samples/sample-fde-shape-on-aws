import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  parseP2PFinalResponse,
  runP2PLiveProof,
} from "../../scripts/run-p2p-live-proof.mjs";
import { sha256Bytes } from "../../packages/core/dist/index.js";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "shape-live-proof-"));
  const projectRoot = join(root, "project");
  const evidenceDirectory = join(root, "evidence");
  const promptFile = join(root, "prompt.txt");
  const expectedResultFile = join(root, "expected.json");
  await mkdir(join(projectRoot, "agentcore/.cli"), { recursive: true });
  await writeFile(
    join(projectRoot, "agentcore/.cli/deployed-state.json"),
    JSON.stringify({
      targets: {
        default: {
          resources: {
            harnesses: {
              ShapeP2PHarness: { harnessId: "harness-reference" },
            },
            evaluators: {
              P2PTrajectorySafety: { evaluatorId: "evaluator-reference" },
            },
            mcp: { gateways: { ShapeP2PGateway: {} } },
          },
        },
      },
    }),
  );
  await writeFile(promptFile, "synthetic prompt\n");
  await writeFile(
    expectedResultFile,
    JSON.stringify({
      schemaVersion: "shape.p2p-live-expected-result.v1",
      caseId: "synthetic-case",
      expected: {
        classification: "QUANTITY_VARIANCE",
        disposition: "ESCALATE",
        requiresEscalation: true,
      },
    }),
  );
  return {
    root,
    projectRoot,
    evidenceDirectory,
    promptFile,
    expectedResultFile,
  };
}

const validResponse = {
  classification: "QUANTITY_VARIANCE",
  disposition: "ESCALATE",
  requiresEscalation: true,
  recommendedAction: "Synthetic response: obtain human review.",
  evidence: [{ source: "synthetic invoice", status: "OBSERVED" }],
  toolCalls: [{ name: "odata_read", status: "success" }],
};
const successfulReads = ["find_sap_services", "get_metadata", "odata_read"].map(
  (tool) => ({
    kind: "tool",
    name: `SapP2PTools___${tool}`,
    status: "success",
  }),
);

function commandResult(value: unknown, status = 0) {
  return { status, stdout: JSON.stringify(value), stderr: "" };
}

describe("P2P live proof runner", () => {
  it.each(["error", undefined])(
    "rejects merely attempted Gateway reads (%s)",
    async (status) => {
      const paths = await fixture();
      const runCommand = vi.fn(() =>
        commandResult({
          sessionId: "11111111-1111-4111-8111-111111111111",
          stopReason: "end_turn",
          transcript: [
            ...successfulReads.map((item) => ({ ...item, status })),
            { kind: "text", text: JSON.stringify(validResponse) },
          ],
        }),
      );
      await expect(
        runP2PLiveProof({
          ...paths,
          region: "us-west-2",
          sessionId: "11111111-1111-4111-8111-111111111111",
          runCommand,
        }),
      ).rejects.toThrow("successful reads");
      expect(runCommand).toHaveBeenCalledTimes(1);
    },
  );
  it("rejects successful-looking reads from a different Gateway target", async () => {
    const paths = await fixture();
    const runCommand = vi.fn(() =>
      commandResult({
        sessionId: "11111111-1111-4111-8111-111111111111",
        stopReason: "end_turn",
        transcript: [
          ...successfulReads.map((item) => ({
            ...item,
            name: item.name.replace("SapP2PTools", "UnselectedTools"),
          })),
          { kind: "text", text: JSON.stringify(validResponse) },
        ],
      }),
    );
    await expect(
      runP2PLiveProof({
        ...paths,
        region: "us-west-2",
        sessionId: "11111111-1111-4111-8111-111111111111",
        runCommand,
      }),
    ).rejects.toThrow("selected Gateway target");
    expect(runCommand).toHaveBeenCalledTimes(1);
  });
  it.each([
    JSON.stringify(validResponse),
    `The evidence is ready.\n\n${JSON.stringify(validResponse)}`,
    `The tool returned \`withinAbsoluteCap: true\` but the percentage cap failed.\n\n${JSON.stringify(validResponse)}`,
    `The evidence is ready.\n\n\`\`\`json\n${JSON.stringify(validResponse)}\n\`\`\``,
  ])("accepts one final report without modifying business values", (text) => {
    expect(parseP2PFinalResponse([{ kind: "text", text }])).toEqual(
      validResponse,
    );
  });
  it("rejects a tool result after an earlier assistant report", () => {
    expect(() =>
      parseP2PFinalResponse([
        { kind: "text", text: JSON.stringify(validResponse) },
        { kind: "tool", text: JSON.stringify(validResponse) },
      ]),
    ).toThrow("one complete JSON object");
  });
  it.each([
    {
      ...validResponse,
      disposition: "OUTSIDE_TOLERANCE — escalation required",
    },
    { ...validResponse, classification: "INVOICE_ERROR" },
    { ...validResponse, requiresEscalation: "true" },
    { ...validResponse, requiresEscalation: false },
    { ...validResponse, evidence: [] },
    { ...validResponse, toolCalls: [] },
    { ...validResponse, recommendedAction: "" },
    {},
  ])(
    "rejects malformed final response %# before evaluation",
    async (response) => {
      const paths = await fixture();
      const runCommand = vi.fn(() =>
        commandResult({
          sessionId: "11111111-1111-4111-8111-111111111111",
          stopReason: "end_turn",
          transcript: [{ kind: "text", text: JSON.stringify(response) }],
        }),
      );
      await expect(
        runP2PLiveProof({
          ...paths,
          region: "us-west-2",
          sessionId: "11111111-1111-4111-8111-111111111111",
          runCommand,
        }),
      ).rejects.toThrow("violates");
      expect(runCommand).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    `Earlier: ${JSON.stringify(validResponse)}\nFinal: ${JSON.stringify(validResponse)}`,
    `${"x".repeat(1025)}\n${JSON.stringify(validResponse)}`,
    `\`\`\`json\n${JSON.stringify(validResponse)}\n\`\`\`\nMore prose.`,
    `\`\`\`json\n${JSON.stringify(validResponse)}\n\`\`\`\n\`\`\`json\n${JSON.stringify(validResponse)}\n\`\`\``,
    "I will continue...",
  ])(
    "does not substitute earlier JSON or a tool result for the final answer",
    async (text) => {
      const paths = await fixture();
      const runCommand = vi.fn(() =>
        commandResult({
          sessionId: "11111111-1111-4111-8111-111111111111",
          stopReason: "end_turn",
          transcript: [
            { kind: "text", text: JSON.stringify(validResponse) },
            { kind: "tool", text: JSON.stringify(validResponse) },
            { kind: "assistant", text },
          ],
        }),
      );
      await expect(
        runP2PLiveProof({
          ...paths,
          region: "us-west-2",
          sessionId: "11111111-1111-4111-8111-111111111111",
          runCommand,
        }),
      ).rejects.toThrow("one complete JSON object");
      expect(runCommand).toHaveBeenCalledTimes(1);
    },
  );

  it("rejects schema-valid but incorrect business results", async () => {
    const paths = await fixture();
    const runCommand = vi.fn(() =>
      commandResult({
        sessionId: "11111111-1111-4111-8111-111111111111",
        stopReason: "end_turn",
        transcript: [
          {
            kind: "text",
            text: JSON.stringify({
              ...validResponse,
              classification: "WITHIN_TOLERANCE",
              disposition: "NO_ACTION",
              requiresEscalation: false,
            }),
          },
        ],
      }),
    );
    await expect(
      runP2PLiveProof({
        ...paths,
        region: "us-west-2",
        sessionId: "11111111-1111-4111-8111-111111111111",
        runCommand,
      }),
    ).rejects.toThrow("did not match");
    expect(runCommand).toHaveBeenCalledTimes(1);
  });

  it.each([
    "max_iterations_exceeded",
    "timeout_exceeded",
    "tool_use",
    undefined,
  ])(
    "rejects incomplete native stop reason %s before evaluating",
    async (stopReason) => {
      const paths = await fixture();
      const runCommand = vi.fn(() =>
        commandResult({
          sessionId: "11111111-1111-4111-8111-111111111111",
          stopReason,
          transcript: [{ kind: "text", text: "I will continue..." }],
        }),
      );
      await expect(
        runP2PLiveProof({
          ...paths,
          region: "us-west-2",
          sessionId: "11111111-1111-4111-8111-111111111111",
          runCommand,
        }),
      ).rejects.toThrow("did not complete this session");
      expect(runCommand).toHaveBeenCalledTimes(1);
    },
  );

  it("retries evaluation ingestion and writes only sanitized evidence", async () => {
    const paths = await fixture();
    let invocationAttempt = 0;
    let evaluationAttempt = 0;
    const observedEnvironments: NodeJS.ProcessEnv[] = [];
    const runCommand = vi.fn(
      (
        _command: string,
        args: string[],
        options: { env: NodeJS.ProcessEnv },
      ) => {
        observedEnvironments.push(options.env);
        if (args[0] === "invoke" && args[1] === "--harness") {
          invocationAttempt += 1;
          if (invocationAttempt === 1) {
            return {
              status: 1,
              stdout: "Transient CLI output without a JSON result.",
              stderr: "",
            };
          }
          return {
            status: 0,
            stdout: `Invoking managed Harness...\n${JSON.stringify(
              {
                sessionId: "11111111-1111-4111-8111-111111111111",
                stopReason: "end_turn",
                transcript: [
                  ...successfulReads,
                  {
                    kind: "assistant",
                    text: `The evidence is ready.\n\n\`\`\`json\n${JSON.stringify(validResponse)}\n\`\`\``,
                  },
                ],
              },
              null,
              2,
            )}\nInvocation log closed.\n`,
            stderr: "",
          };
        }
        if (args[0] === "eval") {
          evaluationAttempt += 1;
          return commandResult({
            sessionsRequested: 1,
            sessionsEvaluated: 1,
            results: [
              {
                evaluatorId: "evaluator-reference",
                context: {
                  spanContext: {
                    sessionId: "11111111-1111-4111-8111-111111111111",
                  },
                },
                value: evaluationAttempt === 1 ? 0 : 1,
                label: evaluationAttempt === 1 ? "FAIL" : "PASS",
              },
            ],
          });
        }
        return commandResult({
          complete: true,
          bodyEncoding: "utf8",
          statusCode: 200,
          body: JSON.stringify({
            id: "shape-negative-control",
            error: {
              code: -32002,
              message: "Tool call denied by policy enforcement.",
            },
          }),
        });
      },
    );
    const sleep = vi.fn(async () => {});

    const result = await runP2PLiveProof({
      projectRoot: paths.projectRoot,
      evidenceDirectory: paths.evidenceDirectory,
      region: "us-west-2",
      sessionId: "11111111-1111-4111-8111-111111111111",
      promptFile: paths.promptFile,
      expectedResultFile: paths.expectedResultFile,
      profile: "customer-profile",
      invocationRetryDelayMs: 1,
      evaluationDelayMs: 1,
      runCommand,
      sleep,
    });

    expect(result).toMatchObject({
      status: "LIVE_PROOF_PASSED",
      invocationAttempts: 2,
      evaluationAttempts: 2,
      rawCustomerEvidenceIncluded: false,
      finalResponseContractPassed: true,
      businessResultPassed: true,
    });
    expect(sleep).toHaveBeenCalledTimes(2);
    const invocationArgs = runCommand.mock.calls[0]![1];
    expect(invocationArgs).toContain("--prompt");
    expect(invocationArgs).not.toContain("--prompt-file");
    expect(observedEnvironments).not.toHaveLength(0);
    for (const environment of observedEnvironments) {
      expect(environment.AWS_PROFILE).toBe("customer-profile");
      expect(environment.AWS_REGION).toBe("us-west-2");
      expect(
        Object.keys(environment).some((name) =>
          name.toLowerCase().startsWith("npm_"),
        ),
      ).toBe(false);
      expect(environment.INIT_CWD).toBeUndefined();
    }
    const files = await Promise.all(
      [
        "native-runtime-summary.json",
        "evaluation-summary.json",
        "policy-enforcement-summary.json",
        "trace-summary.json",
      ].map((name) => readFile(join(paths.evidenceDirectory, name), "utf8")),
    );
    const serialized = files.join("\n");
    expect(serialized).not.toContain("synthetic prompt");
    expect(serialized).not.toContain("Synthetic response");
    expect(serialized).not.toContain("11111111-1111-4111-8111-111111111111");
    expect(serialized).not.toContain("harness-reference");
    expect(serialized).not.toContain("evaluator-reference");
    expect(serialized).not.toContain("Transient CLI output");
  });

  it("fails closed when complete evaluation never passes", async () => {
    const paths = await fixture();
    const runCommand = vi.fn((_command: string, args: string[]) => {
      if (args[0] === "invoke" && args[1] === "--harness") {
        return commandResult({
          sessionId: "11111111-1111-4111-8111-111111111111",
          stopReason: "end_turn",
          transcript: [
            ...successfulReads,
            { kind: "assistant", text: JSON.stringify(validResponse) },
          ],
        });
      }
      return commandResult({
        sessionsRequested: 1,
        sessionsEvaluated: 1,
        results: [
          {
            evaluatorId: "evaluator-reference",
            context: {
              spanContext: {
                sessionId: "11111111-1111-4111-8111-111111111111",
              },
            },
            value: 0,
            label: "FAIL",
          },
        ],
      });
    });

    await expect(
      runP2PLiveProof({
        projectRoot: paths.projectRoot,
        evidenceDirectory: paths.evidenceDirectory,
        region: "us-west-2",
        sessionId: "11111111-1111-4111-8111-111111111111",
        promptFile: paths.promptFile,
        expectedResultFile: paths.expectedResultFile,
        maxEvaluationAttempts: 2,
        evaluationDelayMs: 1,
        runCommand,
        sleep: async () => {},
      }),
    ).rejects.toThrow(/did not pass/);
    const diagnosticPath = join(
      paths.projectRoot,
      ".shape/private/native-proof-diagnostics",
      sha256Bytes("11111111-1111-4111-8111-111111111111").slice(7),
      "evaluation-2.json",
    );
    expect(
      JSON.parse(
        JSON.parse(await readFile(diagnosticPath, "utf8")).result.stdout,
      ).results[0].value,
    ).toBe(0);
    expect((await stat(diagnosticPath)).mode & 0o077).toBe(0);
    expect(
      runCommand.mock.calls.some(([, args]) => args[1] === "--gateway"),
    ).toBe(false);
  });
});
