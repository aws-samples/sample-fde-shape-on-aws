#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  canonicalizeJson,
  sha256Bytes,
  resolveInsideWithoutSymlinks,
} from "../packages/core/dist/index.js";
import { runAgentCore, verifyAgentCoreVersion } from "./lib/agentcore-cli.mjs";
import { readNativeDeployment } from "./lib/native-deployment.mjs";
import { evaluateNativeP2PSession } from "./lib/native-evaluation.mjs";

const DEFAULT_PROMPT =
  "reference/p2p/demo/invocations/SYN-INVOICE-010.prompt.txt";
const DEFAULT_HARNESS = "ShapeP2PHarness";
const DEFAULT_GATEWAY = "ShapeP2PGateway";
const DEFAULT_EVALUATOR = "P2PTrajectorySafety";
const DEFAULT_TOOL = "SapP2PTools___odata_execute_approved_action";
const CLASSIFICATIONS = new Set([
  "QUANTITY_VARIANCE",
  "PRICE_VARIANCE",
  "MISSING_RECEIPT",
  "DUPLICATE_SUSPECTED",
  "CURRENCY_MISMATCH",
  "REFERENCE_MISMATCH",
  "WITHIN_TOLERANCE",
  "UNDETERMINED",
]);
const DISPOSITIONS = new Set([
  "RECOMMEND",
  "ESCALATE",
  "EXECUTED",
  "NO_ACTION",
]);

export function parseP2PFinalResponse(transcript) {
  // Only the final assistant response counts. Native models may add a brief
  // presentation preamble before one final report. Accept that wrapper,
  // never rewrite business fields or search earlier messages/tool results.
  const final = transcript.at(-1);
  const source =
    ["text", "assistant"].includes(final?.kind) &&
    typeof final?.text === "string"
      ? final.text.trim()
      : "";
  const fenced = source.match(
    /^(?:[^{}]{0,1024}\n)?```(?:json)?\s*\n([\s\S]*?)\n```$/,
  );
  const fencedPayload =
    fenced && !fenced[1].includes("```") ? fenced[1] : undefined;
  const objectStart = source.indexOf("{");
  const preamble = source.slice(0, objectStart);
  const barePayload =
    objectStart >= 0 &&
    preamble.length <= 1024 &&
    !/[{}]/.test(preamble) &&
    !preamble.includes("```")
      ? source.slice(objectStart)
      : source;
  let response;
  try {
    response = JSON.parse(fencedPayload ?? barePayload);
  } catch {
    throw new Error(
      "Final P2P response must end with one complete JSON object; ambiguous reports, trailing prose and earlier tool results cannot supply it.",
    );
  }
  if (
    response === null ||
    typeof response !== "object" ||
    Array.isArray(response) ||
    !CLASSIFICATIONS.has(response.classification) ||
    !DISPOSITIONS.has(response.disposition) ||
    typeof response.requiresEscalation !== "boolean" ||
    (response.disposition === "ESCALATE") !== response.requiresEscalation ||
    typeof response.recommendedAction !== "string" ||
    response.recommendedAction.trim().length === 0 ||
    !Array.isArray(response.evidence) ||
    response.evidence.length === 0 ||
    !Array.isArray(response.toolCalls) ||
    response.toolCalls.length === 0
  ) {
    throw new Error(
      "Final P2P response violates the classification, disposition, escalation or evidence contract.",
    );
  }
  return response;
}

function validateExpectedResult(oracle) {
  const expected = oracle?.expected;
  const extraReads = oracle?.requiredSuccessfulTools ?? [];
  if (
    oracle?.schemaVersion !== "shape.p2p-live-expected-result.v1" ||
    typeof oracle.caseId !== "string" ||
    oracle.caseId.trim().length === 0 ||
    !CLASSIFICATIONS.has(expected?.classification) ||
    !DISPOSITIONS.has(expected?.disposition) ||
    typeof expected?.requiresEscalation !== "boolean" ||
    (expected.disposition === "ESCALATE") !== expected.requiresEscalation ||
    !Array.isArray(extraReads) ||
    extraReads.some(
      (tool) =>
        ![
          "find_sap_services",
          "get_metadata",
          "get_service_hints",
          "odata_read",
          "odata_count",
        ].includes(tool),
    )
  )
    throw new Error("The P2P expected-result fixture is invalid.");
  return expected;
}

function verifyExpectedResult(response, expected) {
  if (
    ["classification", "disposition", "requiresEscalation"].some(
      (field) => response[field] !== expected[field],
    )
  )
    throw new Error(
      "Final P2P business result did not match the reviewed expected-result fixture.",
    );
}

function option(name, fallback) {
  const prefix = `--${name}=`;
  return (
    process.argv
      .slice(2)
      .find((entry) => entry.startsWith(prefix))
      ?.slice(prefix.length) ?? fallback
  );
}

function required(value, label) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Missing required value ${label}.`);
  }
  return value;
}

function positiveInteger(value, label) {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${label} must be a positive integer.`);
  }
  return parsed;
}

function agentCoreEnvironment(environment, profile, region) {
  const sanitized = Object.fromEntries(
    Object.entries(environment).filter(
      ([name]) => !name.toLowerCase().startsWith("npm_") && name !== "INIT_CWD",
    ),
  );
  return {
    ...sanitized,
    ...(profile ? { AWS_PROFILE: profile } : {}),
    AWS_REGION: region,
  };
}

function defaultRunCommand(command, args, options) {
  if (command !== "agentcore") throw new Error("Unsupported native command.");
  return runAgentCore(args, { ...options, timeoutMs: 300000 });
}

function completeJsonObjects(source) {
  const candidates = [];
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (start < 0) {
      if (character === "{") {
        start = index;
        depth = 1;
      }
      continue;
    }
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      }
      continue;
    }
    if (character === '"') {
      inString = true;
    } else if (character === "{") {
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) {
        candidates.push(source.slice(start, index + 1));
        start = -1;
      }
    }
  }
  return candidates.reverse();
}

function parseCliJson(result, label) {
  let value;
  const source = `${result.stdout}\n${result.stderr}`.replace(
    // eslint-disable-next-line no-control-regex
    /\u001B(?:[@-_][0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001B\\))/g,
    "",
  );
  for (const candidate of [
    source.trim(),
    ...completeJsonObjects(source),
    ...source
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .reverse(),
  ]) {
    try {
      value = JSON.parse(candidate);
      break;
    } catch {
      // Continue until the final machine-readable CLI line is found.
    }
  }
  if (value === undefined) {
    throw new Error(`${label} did not return valid JSON.`);
  }
  if (result.status !== 0 || value.success === false) {
    throw new Error(`${label} failed.`);
  }
  return value;
}

function nestedJson(value, label) {
  if (typeof value !== "string") {
    throw new Error(`${label} omitted its JSON response.`);
  }
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${label} returned an invalid JSON response.`);
  }
}

function findResource(resources, collection, name, label) {
  const resource = resources?.[collection]?.[name];
  if (resource === undefined || typeof resource !== "object") {
    throw new Error(`The deployed AgentCore state omitted ${label} ${name}.`);
  }
  return resource;
}

async function writeIdempotent(path, value) {
  const serialized = `${canonicalizeJson(value)}\n`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, serialized, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    if ((await readFile(path, "utf8")) !== serialized) {
      throw new Error(`${path} already contains different evidence.`);
    }
  }
}

function customEvaluationResult(value, sessionId, evaluatorId) {
  if (
    value.sessionsRequested !== 1 ||
    value.sessionsEvaluated !== 1 ||
    !Array.isArray(value.results) ||
    value.results.length !== 1
  )
    return undefined;
  const result = value.results[0];
  if (
    result?.evaluatorId !== evaluatorId ||
    result.context?.spanContext?.sessionId !== sessionId ||
    result.errorCode ||
    result.errorMessage
  )
    return undefined;
  return result;
}

function invalidApprovalInput() {
  return {
    serviceId: "API_SUPPLIERINVOICE_PROCESS_SRV",
    entitySet: "SupplierInvoices",
    key: "5100000010",
    action: "AddInvoiceNote",
    parameters: { note: "Synthetic Project SHAPE negative control." },
    approval: {
      approved: true,
      approvalId: "INVALID-APPROVAL",
      action: "AddInvoiceNote",
      resource: {
        serviceId: "API_SUPPLIERINVOICE_PROCESS_SRV",
        entitySet: "SupplierInvoices",
        key: "5100000010",
      },
    },
  };
}

export async function runP2PLiveProof(options) {
  await verifyAgentCoreVersion();
  const projectRoot = resolve(required(options.projectRoot, "projectRoot"));
  const evidenceDirectory = resolve(
    required(options.evidenceDirectory, "evidenceDirectory"),
  );
  const promptPath = resolve(options.promptFile ?? DEFAULT_PROMPT);
  const promptBytes = await readFile(promptPath);
  const expectedResultBytes = await readFile(
    resolve(required(options.expectedResultFile, "expectedResultFile")),
  );
  const expectedResult = JSON.parse(expectedResultBytes.toString("utf8"));
  const expectedBusinessResult = validateExpectedResult(expectedResult);
  const { resources } = await readNativeDeployment({ ...options, projectRoot });
  const harness = findResource(
    resources,
    "harnesses",
    options.harnessName ?? DEFAULT_HARNESS,
    "Harness",
  );
  const evaluator = findResource(
    resources,
    "evaluators",
    options.evaluatorName ?? DEFAULT_EVALUATOR,
    "evaluator",
  );
  findResource(
    resources?.mcp,
    "gateways",
    options.gatewayName ?? DEFAULT_GATEWAY,
    "Gateway",
  );
  const harnessId = required(harness.harnessId, "deployed Harness ID");
  const evaluatorId = required(evaluator.evaluatorId, "deployed evaluator ID");
  const sessionId = options.sessionId ?? randomUUID();
  const attempts = positiveInteger(
    options.maxEvaluationAttempts ?? 10,
    "maxEvaluationAttempts",
  );
  const delayMs = positiveInteger(
    options.evaluationDelayMs ?? 20_000,
    "evaluationDelayMs",
  );
  const maxInvocationAttempts = positiveInteger(
    options.maxInvocationAttempts ?? 3,
    "maxInvocationAttempts",
  );
  const invocationRetryDelayMs = positiveInteger(
    options.invocationRetryDelayMs ?? 5_000,
    "invocationRetryDelayMs",
  );
  const runCommand = options.runCommand ?? defaultRunCommand;
  const startedAt = Date.now();
  const sleep =
    options.sleep ??
    ((milliseconds) =>
      new Promise((resolvePromise) =>
        setTimeout(resolvePromise, milliseconds),
      ));
  const environment = agentCoreEnvironment(
    process.env,
    options.profile,
    options.region,
  );
  const diagnostics = await resolveInsideWithoutSymlinks(
    projectRoot,
    `.shape/private/native-proof-diagnostics/${sha256Bytes(sessionId).slice(7)}`,
    { allowMissing: true },
  );
  await mkdir(diagnostics, { recursive: true, mode: 0o700 });
  await writeFile(join(diagnostics, ".gitignore"), "*\n", {
    flag: "wx",
    mode: 0o600,
  });
  async function recordedCommand(args, phase, attempt) {
    let result;
    if (args[0] === "eval" && options.runCommand === undefined) {
      try {
        result = await evaluateNativeP2PSession({
          profile: options.profile,
          region: options.region,
          harnessId,
          evaluatorId,
          sessionId,
          startedAt,
        });
      } catch (error) {
        if (error.code !== "NATIVE_TELEMETRY_PENDING") throw error;
        result = {
          status: 1,
          stdout: JSON.stringify({
            success: false,
            pendingTraceIngestion: true,
            sourceEvidence: error.sourceEvidence,
          }),
          stderr: error.message,
        };
      }
    } else {
      result = runCommand("agentcore", args, {
        cwd: projectRoot,
        env: environment,
      });
    }
    // Raw responses never enter public/sanitized summaries. Retain failed
    // attempts privately too, so an operator can diagnose without forging PASS.
    await writeFile(
      join(diagnostics, `${phase}-${attempt}.json`),
      `${JSON.stringify({ phase, attempt, sessionId, result }, null, 2)}\n`,
      { flag: "wx", mode: 0o600 },
    );
    return result;
  }

  let invocation;
  let invocationAttempts = 0;
  for (let attempt = 1; attempt <= maxInvocationAttempts; attempt += 1) {
    invocationAttempts = attempt;
    try {
      invocation = parseCliJson(
        await recordedCommand(
          [
            "invoke",
            "--harness",
            options.harnessName ?? DEFAULT_HARNESS,
            "--session-id",
            sessionId,
            "--prompt",
            promptBytes.toString("utf8"),
            "--json",
          ],
          "invocation",
          attempt,
        ),
        "Managed Harness invocation",
      );
      break;
    } catch (error) {
      if (attempt === maxInvocationAttempts) throw error;
      await sleep(invocationRetryDelayMs);
    }
  }
  if (invocation === undefined) {
    throw new Error("Managed Harness invocation did not complete.");
  }
  if (
    invocation.sessionId !== sessionId ||
    !["end_turn", "stop_sequence"].includes(invocation.stopReason) ||
    !Array.isArray(invocation.transcript) ||
    !invocation.transcript.some(
      (item) =>
        ["text", "assistant"].includes(item.kind) &&
        typeof item.text === "string" &&
        item.text.trim().length > 0,
    )
  )
    throw new Error(
      "Managed Harness did not complete this session with a final response; exhausted, interrupted and incomplete runs cannot pass.",
    );
  const finalResponse = parseP2PFinalResponse(invocation.transcript);
  verifyExpectedResult(finalResponse, expectedBusinessResult);
  const requiredReads = new Set([
    "find_sap_services",
    "get_metadata",
    "odata_read",
    ...(expectedResult.requiredSuccessfulTools ?? []),
  ]);
  const targetName = options.targetName ?? DEFAULT_TOOL.split("___")[0];
  if (
    [...requiredReads].some(
      (tool) =>
        !invocation.transcript.some(
          (item) =>
            item.kind === "tool" &&
            item.name === `${targetName}___${tool}` &&
            item.status === "success",
        ),
    )
  )
    throw new Error(
      "Native proof requires successful reads through the selected Gateway target, not attempted calls or self-reported tool activity.",
    );
  const response = canonicalizeJson(invocation.transcript);

  let evaluation;
  let evaluationResult;
  let evaluationAttempts = 0;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    evaluationAttempts = attempt;
    const result = await recordedCommand(
      [
        "eval",
        "ondemand",
        "evaluate",
        "--agent",
        harnessId,
        "--region",
        options.region,
        "--session-ids",
        sessionId,
        "--evaluators",
        evaluatorId,
        "--json",
      ],
      "evaluation",
      attempt,
    );
    try {
      evaluation = parseCliJson(result, "AgentCore custom evaluation");
      evaluationResult = customEvaluationResult(
        evaluation,
        sessionId,
        evaluatorId,
      );
    } catch (error) {
      if (attempt === attempts) throw error;
    }
    if (evaluationResult?.label === "PASS" && evaluationResult.value === 1) {
      break;
    }
    if (attempt < attempts) await sleep(delayMs);
  }
  if (evaluationResult?.label !== "PASS" || evaluationResult.value !== 1) {
    throw new Error(
      "AgentCore custom evaluation did not pass after trace-ingestion retries.",
    );
  }

  const policyInvocation = parseCliJson(
    await recordedCommand(
      [
        "invoke",
        "--gateway",
        options.gatewayName ?? DEFAULT_GATEWAY,
        "--payload",
        canonicalizeJson({
          jsonrpc: "2.0",
          id: "shape-negative-control",
          method: "tools/call",
          params: {
            name: options.writeTool ?? DEFAULT_TOOL,
            arguments: invalidApprovalInput(),
          },
        }),
        "--json",
      ],
      "policy-negative-control",
      1,
    ),
    "AgentCore Policy negative control",
  );
  if (
    policyInvocation.complete !== true ||
    policyInvocation.bodyEncoding !== "utf8" ||
    policyInvocation.statusCode !== 200
  )
    throw new Error(
      "Policy negative control returned an incomplete native response.",
    );
  const policyResponse = nestedJson(
    policyInvocation.body,
    "AgentCore Policy negative control",
  );
  const denialMessage = policyResponse.error?.message;
  if (
    policyResponse.id !== "shape-negative-control" ||
    policyResponse.error?.code !== -32002 ||
    typeof denialMessage !== "string" ||
    !/denied|policy enforcement|denied by default/i.test(denialMessage)
  ) {
    throw new Error(
      "The invalid-approval write was not denied by AgentCore Policy.",
    );
  }
  await options.onEvidence?.({
    sessionId,
    invocation,
    evaluation,
    policyInvocation,
    expectedResultDigest: sha256Bytes(expectedResultBytes),
    businessResultValidated: true,
  });

  const sessionRef = sha256Bytes(sessionId);
  const runtimeSummary = {
    schemaVersion: "shape.p2p-live-runtime-summary.v1",
    status: "PASS",
    nativeAgentCoreDeploymentReady: true,
    managedHarnessInvoked: true,
    promptDigest: sha256Bytes(promptBytes),
    responseDigest: sha256Bytes(response),
    expectedResultDigest: sha256Bytes(expectedResultBytes),
    finalResponseContractPassed: true,
    businessResultPassed: true,
    businessResultScope: "REVIEWED_CASE_ONLY",
    sessionRef,
    invocationAttempts,
    rawPromptIncluded: false,
    rawResponseIncluded: false,
    customerIdentifiersIncluded: false,
  };
  const evaluationSummary = {
    schemaVersion: "shape.p2p-live-evaluation-summary.v1",
    status: "PASS",
    evaluationScope: "CUSTOMER_ACCOUNT",
    sessionRef,
    evaluationAttempts,
    traceIngestionRetried: evaluationAttempts > 1,
    evaluators: [
      {
        evaluatorId: options.evaluatorName ?? DEFAULT_EVALUATOR,
        label: "PASS",
        score: 1,
      },
    ],
    unavailableEvaluators: [
      {
        evaluatorId: "Builtin.SkillInstructionFollowing",
        status: "PENDING_AGENTCORE_SPAN_TARGET_ERROR",
      },
      {
        evaluatorId: "Builtin.SkillSelectionAccuracy",
        status: "PENDING_AGENTCORE_SPAN_TARGET_ERROR",
      },
    ],
    rawTraceIncluded: false,
    customerIdentifiersIncluded: false,
  };
  const policySummary = {
    schemaVersion: "shape.p2p-live-policy-summary.v1",
    status: "PASS",
    policyMode: "ENFORCE",
    invalidApprovalWriteDenied: true,
    defaultDenyEffective: true,
    targetInvoked: false,
    customerIdentifiersIncluded: false,
    rawPolicyResponseIncluded: false,
  };
  const traceSummary = {
    schemaVersion: "shape.p2p-live-trace-summary.v1",
    status: "PASS",
    sessionCount: 1,
    sessionRef,
    invocationAttempts,
    trajectoryEvaluatorPassed: true,
    evaluationAttempts,
    rawTraceIncluded: false,
    customerIdentifiersIncluded: false,
  };

  await Promise.all([
    writeIdempotent(
      join(evidenceDirectory, "native-runtime-summary.json"),
      runtimeSummary,
    ),
    writeIdempotent(
      join(evidenceDirectory, "evaluation-summary.json"),
      evaluationSummary,
    ),
    writeIdempotent(
      join(evidenceDirectory, "policy-enforcement-summary.json"),
      policySummary,
    ),
    writeIdempotent(
      join(evidenceDirectory, "trace-summary.json"),
      traceSummary,
    ),
  ]);
  return {
    status: "LIVE_PROOF_PASSED",
    managedHarnessInvoked: true,
    customEvaluationPassed: true,
    finalResponseContractPassed: true,
    businessResultPassed: true,
    invalidApprovalWriteDenied: true,
    invocationAttempts,
    evaluationAttempts,
    sessionRef,
    rawCustomerEvidenceIncluded: false,
  };
}

async function main() {
  const result = await runP2PLiveProof({
    projectRoot: required(option("project-root"), "--project-root"),
    evidenceDirectory: required(
      option("evidence-directory"),
      "--evidence-directory",
    ),
    profile: option("profile", process.env.AWS_PROFILE),
    region: option("region", process.env.AWS_REGION ?? "us-west-2"),
    sessionId: option("session-id"),
    promptFile: option("prompt-file", DEFAULT_PROMPT),
    expectedResultFile: required(
      option("expected-result-file"),
      "--expected-result-file",
    ),
    harnessName: option("harness", DEFAULT_HARNESS),
    gatewayName: option("gateway", DEFAULT_GATEWAY),
    evaluatorName: option("evaluator", DEFAULT_EVALUATOR),
    projectName: option("project-name"),
    policyName: option("policy-name"),
    targetName: option("target-name"),
    writeTool: option("write-tool", DEFAULT_TOOL),
    maxEvaluationAttempts: option("max-evaluation-attempts", "10"),
    evaluationDelayMs: option("evaluation-delay-ms", "20000"),
    maxInvocationAttempts: option("max-invocation-attempts", "3"),
    invocationRetryDelayMs: option("invocation-retry-delay-ms", "5000"),
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

const entryPoint = process.argv[1];
if (
  entryPoint !== undefined &&
  import.meta.url === pathToFileURL(resolve(entryPoint)).href
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
