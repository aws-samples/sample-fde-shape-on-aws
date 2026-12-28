import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import AjvModule from "ajv";
import type { Options } from "ajv";
import { describe, expect, it, vi } from "vitest";

// @ts-ignore TS6307: this owned asset source is intentionally outside tests/**.
import * as sapAsset from "../../assets/p2p/mcp-sap-odata-p2p/server.js";

const {
  APPROVED_WRITE_ACTION,
  createSapODataP2PMcpServer,
  SyntheticSapODataP2PAdapter,
} = sapAsset;
type ApprovedActionRequest = Parameters<
  InstanceType<typeof SyntheticSapODataP2PAdapter>["executeApprovedAction"]
>[0];

const testDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(testDirectory, "../..");
const assetRoot = resolve(repositoryRoot, "assets/p2p/mcp-sap-odata-p2p");
const mcpServerSchemaPath = resolve(
  repositoryRoot,
  "contracts/external/modelcontextprotocol/server-2025-12-11.schema.json",
);
const serviceId = "API_SUPPLIERINVOICE_PROCESS_SRV";
type AjvConstructor = new (options?: Options) => {
  compile(schema: object): {
    (value: unknown): boolean;
    errors?: unknown;
  };
};
const Ajv = AjvModule as unknown as AjvConstructor;

function parseTextResult(result: unknown): Record<string, unknown> {
  if (
    result === null ||
    typeof result !== "object" ||
    !("content" in result) ||
    !Array.isArray(result.content)
  ) {
    throw new Error("Expected an MCP content result.");
  }
  const first = result.content[0] as
    { type?: unknown; text?: unknown } | undefined;
  if (first?.type !== "text" || first.text === undefined) {
    throw new Error("Expected an MCP text result.");
  }
  if (typeof first.text !== "string") {
    throw new Error("Expected MCP text content.");
  }
  return JSON.parse(first.text) as Record<string, unknown>;
}

describe("SAP OData-shaped P2P MCP asset", () => {
  const noteRequest: ApprovedActionRequest = {
    serviceId,
    entitySet: "SupplierInvoices",
    key: "5100000010",
    action: APPROVED_WRITE_ACTION,
    parameters: { note: "Exact synthetic human-reviewed note." },
  };

  it("rejects forged model approval and expired host confirmation without mutation", async () => {
    const adapter = new SyntheticSapODataP2PAdapter();
    const approve = vi.fn(async () => true);
    await expect(
      adapter.executeApprovedAction(
        {
          ...noteRequest,
          approval: { approved: true, approvalId: "SYN-APPROVAL-forged" },
        } as ApprovedActionRequest,
        approve,
      ),
    ).rejects.toThrow();
    expect(approve).not.toHaveBeenCalled();
    const clock = vi.spyOn(Date, "now");
    try {
      clock.mockReturnValueOnce(1000).mockReturnValueOnce(61_001);
      await expect(
        adapter.executeApprovedAction(noteRequest, approve),
      ).rejects.toThrow("expired");
    } finally {
      clock.mockRestore();
    }
    expect(
      (await adapter.read({ serviceId, entitySet: "SupplierInvoices" }))
        .value[0]?.ResolutionNote,
    ).not.toBe(noteRequest.parameters.note);
  });

  it.each(["accept", "decline", "cancel", "false", "unsupported"])(
    "enforces native MCP form elicitation at the write boundary: %s",
    async (decision) => {
      const adapter = new SyntheticSapODataP2PAdapter();
      const server = createSapODataP2PMcpServer(adapter);
      const client = new Client(
        { name: "approval-protocol-test", version: "1" },
        {
          capabilities:
            decision === "unsupported" ? {} : { elicitation: { form: {} } },
        },
      );
      let confirmations = 0;
      if (decision !== "unsupported")
        client.setRequestHandler(ElicitRequestSchema, async (request) => {
          confirmations++;
          expect(request.params.mode).toBe("form");
          expect(request.params.message).toContain(noteRequest.parameters.note);
          expect(request.params.message).toContain(noteRequest.key);
          return decision === "accept" || decision === "false"
            ? { action: "accept", content: { approve: decision === "accept" } }
            : { action: decision as "decline" | "cancel" };
        });
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          const result = await client.callTool({
            name: "odata_execute_approved_action",
            arguments: { ...noteRequest },
          });
          expect(result.isError === true).toBe(decision !== "accept");
        }
        expect(confirmations).toBe(decision === "unsupported" ? 0 : 2);
        const records = await adapter.read({
          serviceId,
          entitySet: "SupplierInvoices",
        });
        expect(
          records.value[0]?.ResolutionNote === noteRequest.parameters.note,
        ).toBe(decision === "accept");
      } finally {
        await client.close();
        await server.close();
      }
    },
  );

  it("registers the native descriptor tool set through the official SDK", async () => {
    const adapter = new SyntheticSapODataP2PAdapter();
    const server = createSapODataP2PMcpServer(adapter);
    const client = new Client({ name: "m5-test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const listed = await client.listTools();
      const descriptor = JSON.parse(
        readFileSync(resolve(assetRoot, "registry/tools.json"), "utf8"),
      ) as { tools: Array<{ name: string; inputSchema: object }> };
      const nativeDescriptor = JSON.parse(
        readFileSync(
          resolve(assetRoot, "registry/native-descriptor.json"),
          "utf8",
        ),
      ) as {
        recordType: string;
        descriptor: {
          dataSchemaVersion: string;
          dataFile: string;
          additionalData: {
            tools: { dataSchemaVersion: string; dataFile: string };
          };
        };
      };
      const serverDescriptor = JSON.parse(
        readFileSync(resolve(assetRoot, "registry/server.json"), "utf8"),
      ) as Record<string, unknown>;
      const listedNames = listed.tools.map((tool) => tool.name);
      const descriptorNames = descriptor.tools.map((tool) => tool.name);

      expect(nativeDescriptor).toMatchObject({
        recordType: "MCP",
        descriptor: {
          dataSchemaVersion: "2025-12-11",
          dataFile: "server.json",
          additionalData: {
            tools: {
              dataSchemaVersion: "2025-11-25",
              dataFile: "tools.json",
            },
          },
        },
      });
      expect(serverDescriptor).toMatchObject({
        $schema:
          "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
        name: "dev.project-shape/sap-odata-p2p",
        title: "SAP OData-Shaped P2P",
        version: "1.0.3",
        repository: {
          url: "https://github.com/OWNER/REPOSITORY",
          source: "github",
          subfolder: "assets/p2p/mcp-sap-odata-p2p",
        },
      });
      expect(String(serverDescriptor.description).length).toBeGreaterThan(0);
      expect(String(serverDescriptor.description).length).toBeLessThanOrEqual(
        100,
      );
      expect(serverDescriptor).not.toHaveProperty("command");
      expect(serverDescriptor).not.toHaveProperty("args");
      expect(listedNames).toEqual(descriptorNames);
      expect(listedNames).toEqual([
        "find_sap_services",
        "get_metadata",
        "get_service_hints",
        "odata_read",
        "odata_count",
        "odata_execute_approved_action",
      ]);
      expect(listedNames.every((name) => !/delete|bank/i.test(name))).toBe(
        true,
      );
      expect(
        listed.tools
          .slice(0, 5)
          .every((tool) => tool.annotations?.readOnlyHint === true),
      ).toBe(true);

      const writeTool = listed.tools.at(-1);
      expect(writeTool?.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      });
      expect(writeTool?.inputSchema.properties?.action).toEqual({
        type: "string",
        const: APPROVED_WRITE_ACTION,
      });

      const discovery = parseTextResult(
        await client.callTool({
          name: "find_sap_services",
          arguments: { query: "invoice" },
        }),
      );
      expect(discovery).toMatchObject({
        profile: "synthetic",
        services: [{ id: serviceId, version: "0001" }],
      });

      const read = parseTextResult(
        await client.callTool({
          name: "odata_read",
          arguments: {
            serviceId,
            entitySet: "SupplierInvoices",
            select: ["SupplierInvoice", "ExceptionStatus"],
            filters: [
              {
                field: "ExceptionStatus",
                operator: "eq",
                value: "QUANTITY_VARIANCE",
              },
            ],
          },
        }),
      );
      expect(read).toMatchObject({
        "@odata.count": 1,
        value: [
          {
            SupplierInvoice: "5100000010",
            ExceptionStatus: "QUANTITY_VARIANCE",
          },
        ],
      });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("conforms to the Agent Registry MCP server schema", () => {
    const schema = JSON.parse(
      readFileSync(mcpServerSchemaPath, "utf8"),
    ) as object;
    const descriptor = JSON.parse(
      readFileSync(resolve(assetRoot, "registry/server.json"), "utf8"),
    ) as object;
    const validate = new Ajv({
      strict: false,
      validateFormats: false,
    }).compile(schema);

    expect(validate(descriptor), JSON.stringify(validate.errors)).toBe(true);
  });

  it("keeps reads deterministic and enforces exact action/resource approval", async () => {
    const adapter = new SyntheticSapODataP2PAdapter();

    const metadata = await adapter.getMetadata({
      serviceId,
      entitySet: "Suppliers",
    });
    expect(metadata.entitySets[0]?.fields.map((field) => field.name)).toEqual([
      "Supplier",
      "SupplierName",
      "Country",
      "PurchasingBlock",
    ]);
    expect(JSON.stringify(metadata)).not.toMatch(
      /bank|beneficiary|remittance|paymentaccount/i,
    );

    const firstPage = await adapter.read({
      serviceId,
      entitySet: "SupplierInvoices",
      select: ["SupplierInvoice"],
      top: 1,
      skip: 0,
    });
    expect(firstPage).toMatchObject({
      "@odata.count": 2,
      value: [{ SupplierInvoice: "5100000010" }],
      nextSkip: 1,
    });
    await expect(
      adapter.count({
        serviceId,
        entitySet: "MaterialDocumentItems",
        filters: [
          { field: "PurchaseOrder", operator: "eq", value: "4500000011" },
        ],
      }),
    ).resolves.toMatchObject({ count: 0 });

    const approvedRequest: ApprovedActionRequest = {
      serviceId,
      entitySet: "SupplierInvoices",
      key: "5100000010",
      action: APPROVED_WRITE_ACTION,
      parameters: { note: "Synthetic review note." },
    };
    await expect(
      adapter.executeApprovedAction(approvedRequest),
    ).rejects.toThrow("fresh human approval");
    await expect(
      adapter.executeApprovedAction(approvedRequest, async () => false),
    ).rejects.toThrow("fresh human approval");
    await expect(
      adapter.executeApprovedAction(approvedRequest, async (preview) => {
        preview.parameters.note = "Changed while approving.";
        return true;
      }),
    ).rejects.toThrow("changed or its 60-second");

    const executed = await adapter.executeApprovedAction(
      approvedRequest,
      async (preview) => {
        expect(preview).toEqual(approvedRequest);
        return true; // Unit-test host callback, not evidence of human consent.
      },
    );
    expect(executed).toMatchObject({
      action: "AddInvoiceNote",
      status: "EXECUTED",
      resource: {
        serviceId,
        entitySet: "SupplierInvoices",
        key: "5100000010",
      },
      record: {
        SupplierInvoice: "5100000010",
        ResolutionNote: "Synthetic review note.",
        LastChangedAt: "2026-09-21T00:00:00Z",
      },
    });
    expect(executed.approvalId).toMatch(/^[0-9a-f-]{36}$/);

    const verificationRead = await adapter.read({
      serviceId,
      entitySet: "SupplierInvoices",
      select: ["SupplierInvoice", "ResolutionNote"],
      filters: [
        {
          field: "SupplierInvoice",
          operator: "eq",
          value: "5100000010",
        },
      ],
    });
    expect(verificationRead.value).toEqual([
      {
        SupplierInvoice: "5100000010",
        ResolutionNote: "Synthetic review note.",
      },
    ]);
  });

  it("starts and responds over a spawned stdio transport", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--experimental-strip-types", resolve(assetRoot, "server.ts")],
      cwd: repositoryRoot,
      stderr: "pipe",
    });
    const client = new Client({ name: "m5-stdio-test", version: "1.0.0" });

    await client.connect(transport);
    try {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toContain("odata_count");

      const count = parseTextResult(
        await client.callTool({
          name: "odata_count",
          arguments: {
            serviceId,
            entitySet: "SupplierInvoices",
          },
        }),
      );
      expect(count).toMatchObject({ count: 2 });
    } finally {
      await client.close();
    }
  });
});
