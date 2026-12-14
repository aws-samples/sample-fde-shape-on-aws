import { describe, expect, it, vi } from "vitest";
import {
  correlateNativeToolArguments,
  evaluateNativeP2PSession,
} from "../../scripts/lib/native-evaluation.mjs";

const sessionId = "11111111-1111-4111-8111-111111111111";
const serviceName = "harness_ShapeSynthetic_DEFAULT_Harness.DEFAULT";
const now = 1800000000000;
const span = {
  kind: "span",
  traceId: "synthetic-trace",
  spanId: "synthetic-span",
  attributes: {
    "session.id": sessionId,
    "gen_ai.tool.name": "skills",
    "gen_ai.tool.call.id": "skill-1",
  },
  resource: { attributes: { "service.name": serviceName } },
};
const helperLog = {
  traceId: "synthetic-trace",
  attributes: { sessionId },
  resource: { attributes: { "service.name": serviceName } },
  body: {
    output: {
      messages: [
        {
          role: "assistant",
          content: {
            message: JSON.stringify([
              {
                toolUse: {
                  toolUseId: "skill-1",
                  name: "skills",
                  input: { skill_name: "skill-invoice-exception-triage" },
                },
              },
            ]),
          },
        },
      ],
    },
  },
};

function fixture(records: Record<string, unknown>[] = [span, helperLog]) {
  const control = {
    send: vi.fn(async () => ({
      harness: {
        status: "READY",
        environment: {
          agentCoreRuntimeEnvironment: {
            agentRuntimeId: "synthetic-runtime",
            agentRuntimeName: "harness_ShapeSynthetic_DEFAULT_Harness",
            agentRuntimeArn:
              "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/synthetic-runtime",
          },
        },
      },
    })),
  };
  const identity = {
    send: vi.fn(async () => ({ Account: "123456789012" })),
  };
  const logs = {
    send: vi.fn(async (command: unknown) => {
      const request = command as {
        constructor: { name: string };
        input: Record<string, unknown>;
      };
      if (request.constructor.name === "StartQueryCommand")
        return { queryId: "synthetic-query" };
      return {
        status: "Complete",
        statistics: { recordsMatched: records.length },
        results: records.map((record) => [
          { field: "@message", value: JSON.stringify(record) },
        ]),
      };
    }),
  };
  const data = {
    send: vi.fn(async (_command: unknown) => ({
      evaluationResults: [
        {
          evaluatorId: "synthetic-evaluator",
          context: { spanContext: { sessionId } },
          label: "FAIL",
          value: 0,
        },
      ],
    })),
  };
  return {
    region: "us-west-2",
    harnessId: "synthetic-harness",
    evaluatorId: "synthetic-evaluator",
    sessionId,
    startedAt: now - 60000,
    now: () => now,
    sleep: vi.fn(async () => {}),
    clients: { control, identity, logs, data },
  };
}

describe("native AWS evaluation telemetry adapter", () => {
  it("correlates observed arguments onto real spans and preserves backend FAIL", async () => {
    const options = fixture();
    const result = await evaluateNativeP2PSession(options);
    const sent = options.clients.data.send.mock.calls[0]?.[0] as unknown as {
      input: { evaluationInput: { sessionSpans: unknown[] } };
    };
    expect(sent.input.evaluationInput.sessionSpans).toEqual([
      {
        ...span,
        attributes: {
          ...span.attributes,
          "gen_ai.tool.call.arguments":
            '{"skill_name":"skill-invoice-exception-triage"}',
        },
      },
      {
        ...span,
        attributes: {
          ...span.attributes,
          "gen_ai.tool.call.arguments":
            '{"skill_name":"skill-invoice-exception-triage"}',
        },
      },
    ]);
    const output = JSON.parse(result.stdout);
    expect(output.results[0]).toMatchObject({ label: "FAIL", value: 0 });
    expect(output.sourceEvidence.source).toBe(
      "ACTUAL_AWS_CLOUDWATCH_SESSION_TELEMETRY",
    );
    expect(output.sourceEvidence.argumentCorrelations).toHaveLength(2);
    expect(output.sourceEvidence.sources[0].records).toEqual([span, helperLog]);
    for (const [command] of options.clients.logs.send.mock.calls) {
      const request = command as {
        constructor: { name: string };
        input: { queryString?: string; logGroupNames?: string[] };
      };
      if (request.constructor.name !== "StartQueryCommand") continue;
      expect(request.input.queryString).toContain("jsonParse(@message)");
      expect(request.input.queryString).toContain("attributes.`session.id`");
      expect(request.input.queryString).toContain("attributes.sessionId");
      expect(request.input.queryString).toContain(serviceName);
      expect(request.input.queryString).toContain(sessionId);
      expect(request.input.logGroupNames).toHaveLength(1);
    }
  });
  it("does not guess argument matches by tool name or order", () => {
    const { spans, correlations } = correlateNativeToolArguments([
      span,
      { ...helperLog, traceId: "different-trace" },
    ]);
    expect(spans).toEqual([span]);
    expect(correlations).toEqual([]);
  });
  it("does not treat user input as executed assistant tool arguments", () => {
    const block = helperLog.body.output.messages[0];
    const { spans, correlations } = correlateNativeToolArguments([
      span,
      {
        ...helperLog,
        body: { output: { messages: [{ ...block, role: "user" }] } },
      },
    ]);
    expect(spans).toEqual([span]);
    expect(correlations).toEqual([]);
  });
  it("rejects conflicting telemetry for one trace/call pair", () => {
    const block = helperLog.body.output.messages[0];
    const conflict = {
      ...helperLog,
      body: {
        output: {
          messages: [
            {
              ...block,
              content: {
                message: JSON.stringify([
                  {
                    toolUse: {
                      toolUseId: "skill-1",
                      name: "skills",
                      input: { skill_name: "different-skill" },
                    },
                  },
                ]),
              },
            },
          ],
        },
      },
    };
    expect(() =>
      correlateNativeToolArguments([span, helperLog, conflict]),
    ).toThrow("Conflicting");
  });
  it("rejects an attempted rewrite of original span arguments", () => {
    expect(() =>
      correlateNativeToolArguments([
        {
          ...span,
          attributes: {
            ...span.attributes,
            "gen_ai.tool.call.arguments": '{"skill_name":"different-skill"}',
          },
        },
        helperLog,
      ]),
    ).toThrow("Existing span arguments conflict");
  });

  it.each([
    { ...helperLog, attributes: { sessionId: "different-session" } },
    {
      ...helperLog,
      resource: { attributes: { "service.name": "different-runtime" } },
    },
  ])("rejects mixed session or runtime records", async (record) => {
    const options = fixture([span, record]);
    await expect(evaluateNativeP2PSession(options)).rejects.toThrow(
      "outside the exact native session",
    );
    expect(options.clients.data.send).not.toHaveBeenCalled();
  });

  it("does not turn model logs alone into span-backed proof", async () => {
    const options = fixture([helperLog]);
    await expect(evaluateNativeP2PSession(options)).rejects.toThrow(
      "lacks spans",
    );
    expect(options.clients.data.send).not.toHaveBeenCalled();
  });

  it("rejects a caller/runtime account mismatch before querying logs", async () => {
    const options = fixture();
    options.clients.identity.send.mockResolvedValueOnce({
      Account: "000000000000",
    });
    await expect(evaluateNativeP2PSession(options)).rejects.toThrow(
      "runtime/account/Region",
    );
    expect(options.clients.logs.send).not.toHaveBeenCalled();
    expect(options.clients.data.send).not.toHaveBeenCalled();
  });

  it("rejects unbounded historical windows", async () => {
    const options = { ...fixture(), startedAt: now - 31 * 60000 };
    await expect(evaluateNativeP2PSession(options)).rejects.toThrow(
      "bounded fresh invocation window",
    );
    expect(options.clients.control.send).not.toHaveBeenCalled();
  });

  it("fails closed on truncated query results", async () => {
    const options = fixture();
    options.clients.logs.send.mockImplementation(async (command: unknown) => {
      if (
        (command as { constructor: { name: string } }).constructor.name ===
        "StartQueryCommand"
      )
        return { queryId: "synthetic-query" };
      return {
        status: "Complete",
        statistics: { recordsMatched: 10000 },
        results: [],
      };
    });
    await expect(evaluateNativeP2PSession(options)).rejects.toThrow(
      "truncated",
    );
    expect(options.clients.data.send).not.toHaveBeenCalled();
  });
});
