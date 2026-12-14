import {
  CloudWatchLogsClient,
  StartQueryCommand,
  GetQueryResultsCommand,
} from "@aws-sdk/client-cloudwatch-logs";
import {
  BedrockAgentCoreControlClient,
  GetHarnessCommand,
} from "@aws-sdk/client-bedrock-agentcore-control";
import {
  BedrockAgentCoreClient,
  EvaluateCommand,
} from "@aws-sdk/client-bedrock-agentcore";
import { STSClient, GetCallerIdentityCommand } from "@aws-sdk/client-sts";
import { defaultProvider } from "@aws-sdk/credential-provider-node";
import {
  canonicalizeJson,
  sha256Bytes,
} from "../../packages/core/dist/index.js";

const ROW_LIMIT = 10000;
const PAYLOAD_LIMIT = 5 * 1024 * 1024;

function queryLiteral(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_.-]+$/.test(value))
    throw new Error("Native telemetry query identifiers are invalid.");
  return `'${value}'`;
}

export function correlateNativeToolArguments(records) {
  const calls = new Map();
  for (const record of records) {
    if (typeof record.traceId !== "string" || !record.traceId) continue;
    for (const message of record.body?.output?.messages ?? []) {
      if (message?.role !== "assistant") continue;
      let blocks = message.content?.message;
      if (typeof blocks === "string") {
        try {
          blocks = JSON.parse(blocks);
        } catch {
          continue;
        }
      }
      if (!Array.isArray(blocks)) continue;
      for (const block of blocks) {
        const call = block?.toolUse;
        if (
          typeof call?.toolUseId !== "string" ||
          typeof call?.name !== "string" ||
          call.input === null ||
          typeof call.input !== "object" ||
          Array.isArray(call.input)
        )
          continue;
        const key = `${record.traceId}\0${call.toolUseId}`;
        const value = {
          name: call.name,
          input: call.input,
          sourceLogDigest: sha256Bytes(canonicalizeJson(record)),
        };
        const previous = calls.get(key);
        if (
          previous &&
          canonicalizeJson({ name: previous.name, input: previous.input }) !==
            canonicalizeJson({ name: value.name, input: value.input })
        )
          throw new Error(
            "Conflicting native tool arguments share a trace and call ID.",
          );
        calls.set(key, previous ?? value);
      }
    }
  }
  const correlations = [];
  const spans = records
    .filter((record) => "kind" in record)
    .map((span) => {
      const attributes = span.attributes ?? {};
      const callId = attributes["gen_ai.tool.call.id"];
      const toolName = attributes["gen_ai.tool.name"];
      if (
        typeof span.traceId !== "string" ||
        typeof callId !== "string" ||
        !callId
      )
        return span;
      const call = calls.get(`${span.traceId}\0${callId}`);
      if (!call) return span;
      if (
        typeof toolName !== "string" ||
        toolName.split("___").at(-1) !== call.name.split("___").at(-1)
      )
        throw new Error(
          "Native tool names conflict for the same trace and call ID.",
        );
      const serialized = canonicalizeJson(call.input);
      const existing = attributes["gen_ai.tool.call.arguments"];
      if (existing !== undefined) {
        const actual =
          typeof existing === "string" ? JSON.parse(existing) : existing;
        if (canonicalizeJson(actual) !== serialized)
          throw new Error(
            "Existing span arguments conflict with the actual native log.",
          );
        return span;
      }
      correlations.push({
        traceId: span.traceId,
        spanId: span.spanId,
        callId,
        toolName,
        argumentDigest: sha256Bytes(serialized),
        sourceLogDigest: call.sourceLogDigest,
      });
      return {
        ...span,
        attributes: {
          ...attributes,
          "gen_ai.tool.call.arguments": serialized,
        },
      };
    });
  return { spans, correlations };
}

/**
 * Native helper-argument logs use attributes.sessionId; normalized spans use
 * attributes.session.id. The pinned CLI's eval query reads only the latter.
 * Fetch actual AWS records for both keys from the exact owned runtime. The
 * evaluation path retains spans, not logs; correlate observed arguments onto
 * those real spans by trace ID and call ID, retaining original source evidence.
 */
export async function evaluateNativeP2PSession(options) {
  const config = {
    region: options.region,
    credentials: defaultProvider({ profile: options.profile }),
  };
  const clients = options.clients ?? {
    control: new BedrockAgentCoreControlClient(config),
    logs: new CloudWatchLogsClient(config),
    data: new BedrockAgentCoreClient(config),
    identity: new STSClient(config),
  };
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ??
    ((milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const end = now();
  if (
    !Number.isFinite(options.startedAt) ||
    options.startedAt > end ||
    end - options.startedAt > 30 * 60 * 1000
  )
    throw new Error(
      "Native evaluation requires a bounded fresh invocation window.",
    );
  if (!/^[a-f0-9-]{36}$/i.test(options.sessionId))
    throw new Error(
      "Native evaluation requires the exact invocation session ID.",
    );
  const [harnessResponse, identity] = await Promise.all([
    clients.control.send(
      new GetHarnessCommand({ harnessId: options.harnessId }),
    ),
    clients.identity.send(new GetCallerIdentityCommand({})),
  ]);
  const harness = harnessResponse.harness;
  const runtime = harness?.environment?.agentCoreRuntimeEnvironment;
  const arn = runtime?.agentRuntimeArn?.split(":");
  if (
    harness?.status !== "READY" ||
    !runtime?.agentRuntimeId ||
    !runtime?.agentRuntimeName ||
    arn?.[3] !== options.region ||
    arn?.[4] !== identity.Account
  )
    throw new Error(
      "Native telemetry runtime/account/Region binding is invalid.",
    );
  queryLiteral(runtime.agentRuntimeId);
  const serviceName = `${runtime.agentRuntimeName}.DEFAULT`;
  const queryString = [
    "fields jsonParse(@message) as nativeRecord",
    `| filter nativeRecord.resource.attributes.\`service.name\` = ${queryLiteral(serviceName)}`,
    `| filter nativeRecord.attributes.\`session.id\` = ${queryLiteral(options.sessionId)} or nativeRecord.attributes.sessionId = ${queryLiteral(options.sessionId)}`,
    "| sort @timestamp asc",
    `| limit ${ROW_LIMIT}`,
    "| display @message",
  ].join("\n");
  const runtimeGroup = `/aws/bedrock-agentcore/runtimes/${runtime.agentRuntimeId}-DEFAULT`;
  async function query(group) {
    let queryId;
    try {
      queryId = (
        await clients.logs.send(
          new StartQueryCommand({
            logGroupNames: [group],
            startTime: Math.floor((options.startedAt - 60000) / 1000),
            endTime: Math.ceil(end / 1000),
            queryString,
          }),
        )
      ).queryId;
    } catch (error) {
      // The shared spans group is optional; the owned runtime group is not.
      if (group === "aws/spans" && error.name === "ResourceNotFoundException")
        return { group, available: false, records: [] };
      throw error;
    }
    if (!queryId) throw new Error("CloudWatch omitted the native query ID.");
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const result = await clients.logs.send(
        new GetQueryResultsCommand({ queryId }),
      );
      if (result.status === "Complete") {
        const rows = result.results ?? [];
        if (
          rows.length >= ROW_LIMIT ||
          result.statistics?.recordsMatched >= ROW_LIMIT
        )
          throw new Error(
            "Native telemetry was truncated; narrow the invocation scope.",
          );
        const records = rows.map((row) => {
          const value = row.find((field) => field.field === "@message")?.value;
          if (!value)
            throw new Error("Native telemetry omitted its raw message.");
          const record = JSON.parse(value);
          const session =
            record.attributes?.["session.id"] ?? record.attributes?.sessionId;
          if (
            session !== options.sessionId ||
            record.resource?.attributes?.["service.name"] !== serviceName
          )
            throw new Error(
              "CloudWatch returned telemetry outside the exact native session.",
            );
          return record;
        });
        return { group, available: true, queryId, records };
      }
      if (!["Scheduled", "Running"].includes(result.status))
        throw new Error(`Native telemetry query ${result.status ?? "failed"}.`);
      await sleep(1000);
    }
    throw new Error(
      "Native telemetry query did not complete within its bounded wait.",
    );
  }
  const sources = await Promise.all([query(runtimeGroup), query("aws/spans")]);
  const records = sources.flatMap((source) => source.records);
  if (!records.some((record) => "kind" in record)) {
    const error = new Error(
      "Native evaluation lacks spans while trace ingestion is pending.",
    );
    error.code = "NATIVE_TELEMETRY_PENDING";
    error.sourceEvidence = sources;
    throw error;
  }
  const { spans, correlations } = correlateNativeToolArguments(records);
  if (Buffer.byteLength(JSON.stringify(spans), "utf8") > PAYLOAD_LIMIT)
    throw new Error("Native evaluation exceeds the safe payload limit.");
  const evaluated = await clients.data.send(
    new EvaluateCommand({
      evaluatorId: options.evaluatorId,
      evaluationInput: { sessionSpans: spans },
    }),
  );
  const results = evaluated.evaluationResults ?? [];
  return {
    status: 0,
    stdout: JSON.stringify({
      sessionsRequested: 1,
      sessionsEvaluated: results.length > 0 ? 1 : 0,
      results,
      sourceEvidence: {
        source: "ACTUAL_AWS_CLOUDWATCH_SESSION_TELEMETRY",
        harnessId: options.harnessId,
        sessionId: options.sessionId,
        runtimeArn: runtime.agentRuntimeArn,
        sources,
        argumentCorrelations: correlations,
        customerLocalOnly: true,
      },
    }),
    stderr: "",
  };
}
