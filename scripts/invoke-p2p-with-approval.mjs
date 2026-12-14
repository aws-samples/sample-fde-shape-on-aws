#!/usr/bin/env node
// Trusted customer-side client for the native Harness inline-function handoff.
// Not a Harness tool, approval service, or unattended execution entry point.
import { readFile, realpath } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import {
  BedrockAgentCoreClient,
  InvokeHarnessCommand,
} from "@aws-sdk/client-bedrock-agentcore";
import { fromIni } from "@aws-sdk/credential-provider-ini";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";

/** Wait for the complete native handoff boundary before executing anything. */
export async function consumeInlineHandoff(stream, onText = () => {}) {
  const calls = new Map();
  let stopReason;
  for await (const event of stream) {
    if (
      event.contentBlockStart?.start?.toolUse?.name === "request_invoice_note"
    ) {
      const block = event.contentBlockStart;
      calls.set(block.contentBlockIndex, { ...block.start.toolUse, input: "" });
    }
    const block = event.contentBlockDelta;
    if (block?.delta?.toolUse && calls.has(block.contentBlockIndex)) {
      const call = calls.get(block.contentBlockIndex);
      call.input += block.delta.toolUse.input ?? "";
      if (Buffer.byteLength(call.input) > 4096)
        throw new Error(
          "Inline request exceeds the bounded invoice-note contract.",
        );
    }
    if (block?.delta?.text) onText(block.delta.text);
    if (event.messageStop) stopReason = event.messageStop.stopReason;
    if (Object.keys(event).some((key) => key.endsWith("Exception")))
      throw new Error(
        "Native invocation failed; no inline action was executed.",
      );
  }
  if (stopReason !== "tool_use") {
    if (stopReason !== "end_turn")
      throw new Error(
        "No successful native inline handoff; no action was executed.",
      );
    return undefined;
  }
  if (calls.size !== 1)
    throw new Error("Process exactly one confirmed inline handoff at a time.");
  const call = [...calls.values()][0];
  return { toolUseId: call.toolUseId, input: JSON.parse(call.input) };
}

function structuredResult(result) {
  if (result.isError)
    throw new Error("Customer-side MCP rejected the operation.");
  if (!result.structuredContent)
    throw new Error("The customer-side MCP omitted its structured result.");
  return result.structuredContent;
}

export async function executeInlineInvoiceNote(client, input) {
  // The MCP server, not this request, obtains human consent for exact bytes.
  const executed = structuredResult(
    await client.callTool({
      name: "odata_execute_approved_action",
      arguments: input,
    }),
  );
  const verified = structuredResult(
    await client.callTool({
      name: "odata_read",
      arguments: {
        serviceId: input.serviceId,
        entitySet: "SupplierInvoices",
        select: ["SupplierInvoice", "ResolutionNote"],
        filters: [
          { field: "SupplierInvoice", operator: "eq", value: input.key },
        ],
      },
    }),
  );
  if (
    executed.status !== "EXECUTED" ||
    verified.value?.length !== 1 ||
    verified.value[0].ResolutionNote !== input.parameters.note.trim()
  )
    throw new Error(
      "The same customer-side backend did not verify the exact note.",
    );
  return {
    executed,
    verified,
    backend: "SYNTHETIC_CUSTOMER_SIDE_MCP",
    persistence: "PROCESS_MEMORY_ONLY",
    approvalAttestation: "CLIENT_REPORT_NOT_SERVICE_ATTESTED",
  };
}

async function confirmForm(request) {
  if (
    !process.stdin.isTTY ||
    !process.stderr.isTTY ||
    request.params.mode !== "form"
  )
    return { action: "cancel" };
  const reader = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    // JSON escaping prevents model-supplied terminal control sequences.
    process.stderr.write(`${JSON.stringify(request.params.message)}\n`);
    const answer = await reader.question(
      "Type APPROVE for this exact note (60 seconds): ",
      {
        signal: AbortSignal.timeout(60_000),
      },
    );
    return answer === "APPROVE"
      ? { action: "accept", content: { approve: true } }
      : { action: "decline" };
  } catch {
    return { action: "cancel" };
  } finally {
    reader.close();
  }
}

async function main() {
  const options = Object.fromEntries(
    process.argv.slice(2).map((argument) => {
      const match = /^--([a-z-]+)=(.+)$/.exec(argument);
      if (!match) throw new Error("Use explicit --name=value options.");
      return [match[1], match[2]];
    }),
  );
  for (const name of [
    "harness-arn",
    "profile",
    "region",
    "mcp-source",
    "prompt-file",
  ])
    if (!options[name]) throw new Error(`Provide --${name}.`);
  if (!process.stdin.isTTY || !process.stderr.isTTY)
    throw new Error("A trusted interactive customer terminal is required.");
  const source = await realpath(resolve(options["mcp-source"]));
  const prompt = await readFile(resolve(options["prompt-file"]), "utf8");
  if (Buffer.byteLength(prompt) > 16 * 1024)
    throw new Error("Prompt exceeds 16 KiB.");
  const client = new Client(
    { name: "shape-p2p-human-client", version: "1.0.0" },
    {
      capabilities: { elicitation: { form: {} } },
    },
  );
  client.setRequestHandler(ElicitRequestSchema, confirmForm);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--experimental-strip-types", source],
    stderr: "inherit",
  });
  const aws = new BedrockAgentCoreClient({
    region: options.region,
    credentials: fromIni({ profile: options.profile }),
  });
  const runtimeSessionId = randomUUID();
  const consumed = new Set();
  await client.connect(transport);
  try {
    let messages = [{ role: "user", content: [{ text: prompt }] }];
    for (let turn = 0; turn < 4; turn++) {
      const response = await aws.send(
        new InvokeHarnessCommand({
          harnessArn: options["harness-arn"],
          runtimeSessionId,
          messages,
        }),
      );
      const handoff = await consumeInlineHandoff(response.stream, (text) =>
        process.stdout.write(text),
      );
      if (!handoff) return;
      if (!handoff.toolUseId || consumed.has(handoff.toolUseId))
        throw new Error("A duplicate or stale inline request cannot execute.");
      consumed.add(handoff.toolUseId);
      let result;
      let status = "success";
      try {
        result = await executeInlineInvoiceNote(client, handoff.input);
      } catch {
        status = "error";
        result = {
          status: "NOT_CONFIRMED",
          message:
            "The human/client denied the request or execution/verification failed. Do not assume a write occurred or retry silently.",
        };
      }
      messages = [
        {
          role: "user",
          content: [
            {
              toolResult: {
                toolUseId: handoff.toolUseId,
                status,
                content: [{ text: JSON.stringify(result) }],
              },
            },
          ],
        },
      ];
    }
    throw new Error(
      "Inline handoff limit reached; no further action was executed.",
    );
  } finally {
    await client.close();
    aws.destroy();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
