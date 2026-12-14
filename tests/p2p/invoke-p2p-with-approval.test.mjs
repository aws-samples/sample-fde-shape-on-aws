import { describe, expect, it, vi } from "vitest";
import {
  consumeInlineHandoff,
  executeInlineInvoiceNote,
} from "../../scripts/invoke-p2p-with-approval.mjs";

const input = {
  serviceId: "API_SUPPLIERINVOICE_PROCESS_SRV",
  entitySet: "SupplierInvoices",
  key: "5100000010",
  action: "AddInvoiceNote",
  parameters: { note: "Synthetic exact invoice note." },
};
function events(stopReason = "tool_use", extra = []) {
  return [
    {
      contentBlockStart: {
        contentBlockIndex: 0,
        start: {
          toolUse: { name: "request_invoice_note", toolUseId: "pending-1" },
        },
      },
    },
    {
      contentBlockDelta: {
        contentBlockIndex: 0,
        delta: {
          toolUse: { input: JSON.stringify(input) },
        },
      },
    },
    ...extra,
    { messageStop: { stopReason } },
  ];
}

describe("native inline handoff is a request, not approval evidence", () => {
  it("waits for the entire successful handoff before returning an action", async () => {
    let reachedEnd = false;
    async function* stream() {
      yield* events();
      reachedEnd = true;
    }
    expect(await consumeInlineHandoff(stream())).toEqual({
      toolUseId: "pending-1",
      input,
    });
    expect(reachedEnd).toBe(true);
  });
  it.each(["hook_stopped", "max_tokens", undefined])(
    "does not execute an incomplete or denied native boundary: %s",
    async (reason) => {
      const stream =
        reason === undefined ? events().slice(0, -1) : events(reason);
      await expect(consumeInlineHandoff(stream)).rejects.toThrow(
        "No successful",
      );
    },
  );
  it("rejects an exception even after a partial tool request", async () => {
    await expect(
      consumeInlineHandoff(
        events("tool_use", [
          { validationException: { message: "Native rejection" } },
        ]),
      ),
    ).rejects.toThrow("Native invocation failed");
  });
  it("requires one supported, bounded handoff", async () => {
    await expect(
      consumeInlineHandoff([
        ...events().slice(0, -1),
        {
          contentBlockStart: {
            contentBlockIndex: 1,
            start: {
              toolUse: { name: "request_invoice_note", toolUseId: "pending-2" },
            },
          },
        },
        { messageStop: { stopReason: "tool_use" } },
      ]),
    ).rejects.toThrow("exactly one");
    await expect(
      consumeInlineHandoff(
        events("tool_use", [
          {
            contentBlockDelta: {
              contentBlockIndex: 0,
              delta: {
                toolUse: { input: "x".repeat(4097) },
              },
            },
          },
        ]),
      ),
    ).rejects.toThrow("bounded");
    expect(
      await consumeInlineHandoff([{ messageStop: { stopReason: "end_turn" } }]),
    ).toBeUndefined();
  });
  it("does not read a different backend after a failed approval", async () => {
    const client = { callTool: vi.fn(async () => ({ isError: true })) };
    await expect(executeInlineInvoiceNote(client, input)).rejects.toThrow(
      "rejected",
    );
    expect(client.callTool).toHaveBeenCalledTimes(1);
  });
  it("verifies the exact note through the same customer-side MCP connection", async () => {
    const client = {
      callTool: vi
        .fn()
        .mockResolvedValueOnce({ structuredContent: { status: "EXECUTED" } })
        .mockResolvedValueOnce({
          structuredContent: {
            value: [{ ResolutionNote: input.parameters.note }],
          },
        }),
    };
    const result = await executeInlineInvoiceNote(client, input);
    expect(client.callTool.mock.calls.map(([request]) => request.name)).toEqual(
      ["odata_execute_approved_action", "odata_read"],
    );
    expect(result.persistence).toBe("PROCESS_MEMORY_ONLY");
    expect(result.approvalAttestation).toBe(
      "CLIENT_REPORT_NOT_SERVICE_ATTESTED",
    );
    client.callTool
      .mockResolvedValueOnce({ structuredContent: { status: "EXECUTED" } })
      .mockResolvedValueOnce({
        structuredContent: { value: [{ ResolutionNote: "different" }] },
      });
    await expect(executeInlineInvoiceNote(client, input)).rejects.toThrow(
      "did not verify",
    );
  });
});
