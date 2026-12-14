import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

export const SAP_ODATA_P2P_SERVER_NAME = "sap-odata-p2p";
export const SAP_ODATA_P2P_VERSION = "1.0.1";
export const APPROVED_WRITE_ACTION = "AddInvoiceNote";

type JsonPrimitive = string | number | boolean | null;
type ODataRecord = Record<string, JsonPrimitive>;

interface FixtureField {
  name: string;
  type: string;
  nullable: boolean;
}

interface FixtureEntitySet {
  name: string;
  key: string;
  fields: FixtureField[];
  navigationProperties: Array<{
    name: string;
    targetEntitySet: string;
    localField: string;
    targetField: string;
  }>;
}

interface FixtureService {
  id: string;
  title: string;
  version: string;
  description: string;
  hints: string[];
  entitySets: FixtureEntitySet[];
}

interface SyntheticFixture {
  schemaVersion: "shape.sap-odata-p2p-fixture.v1";
  profile: "synthetic";
  services: FixtureService[];
  data: Record<string, Record<string, ODataRecord[]>>;
}

export type FilterOperator = "eq" | "ne" | "gt" | "ge" | "lt" | "le";

export interface ODataFilter {
  field: string;
  operator: FilterOperator;
  value: JsonPrimitive;
}

export interface ODataReadRequest {
  serviceId: string;
  entitySet: string;
  select?: string[] | undefined;
  filters?: ODataFilter[] | undefined;
  top?: number | undefined;
  skip?: number | undefined;
}

export interface ODataCountRequest {
  serviceId: string;
  entitySet: string;
  filters?: ODataFilter[] | undefined;
}

export interface ApprovedActionRequest {
  serviceId: string;
  entitySet: "SupplierInvoices";
  key: string;
  action: typeof APPROVED_WRITE_ACTION;
  parameters: {
    note: string;
  };
}

/** Installed host callback, never a model-supplied tool argument. */
export type RequestWriteApproval = (
  exactRequest: Readonly<ApprovedActionRequest>,
) => Promise<boolean>;

export interface SapODataP2PAdapter {
  readonly profile: string;
  discoverServices(input: { query?: string | undefined }): Promise<{
    profile: string;
    services: Array<{
      id: string;
      title: string;
      version: string;
      description: string;
    }>;
  }>;
  getMetadata(input: {
    serviceId: string;
    entitySet?: string | undefined;
  }): Promise<{
    profile: string;
    serviceId: string;
    entitySets: FixtureEntitySet[];
  }>;
  getServiceHints(input: { serviceId: string }): Promise<{
    profile: string;
    serviceId: string;
    hints: string[];
  }>;
  read(input: ODataReadRequest): Promise<{
    "@odata.context": string;
    "@odata.count": number;
    value: ODataRecord[];
    nextSkip: number | null;
  }>;
  count(input: ODataCountRequest): Promise<{
    "@odata.context": string;
    count: number;
  }>;
  executeApprovedAction(
    input: ApprovedActionRequest,
    requestApproval?: RequestWriteApproval,
  ): Promise<{
    action: typeof APPROVED_WRITE_ACTION;
    resource: { serviceId: string; entitySet: "SupplierInvoices"; key: string };
    approvalId: string;
    status: "EXECUTED";
    record: ODataRecord;
  }>;
}

const serviceIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Z0-9_]+$/);
const entitySetSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z][A-Za-z0-9_]*$/);
const fieldNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z][A-Za-z0-9_]*$/);
const filterValueSchema = z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
const filterSchema = z
  .object({
    field: fieldNameSchema,
    operator: z.enum(["eq", "ne", "gt", "ge", "lt", "le"]),
    value: filterValueSchema,
  })
  .strict();

export const findSapServicesInputSchema = z
  .object({
    query: z.string().min(1).max(100).optional(),
  })
  .strict();
export const getMetadataInputSchema = z
  .object({
    serviceId: serviceIdSchema,
    entitySet: entitySetSchema.optional(),
  })
  .strict();
export const getServiceHintsInputSchema = z
  .object({
    serviceId: serviceIdSchema,
  })
  .strict();
export const odataReadInputSchema = z
  .object({
    serviceId: serviceIdSchema,
    entitySet: entitySetSchema,
    select: z.array(fieldNameSchema).min(1).max(40).optional(),
    filters: z.array(filterSchema).max(20).optional(),
    top: z.number().int().min(1).max(100).default(25),
    skip: z.number().int().min(0).default(0),
  })
  .strict();
export const odataCountInputSchema = z
  .object({
    serviceId: serviceIdSchema,
    entitySet: entitySetSchema,
    filters: z.array(filterSchema).max(20).optional(),
  })
  .strict();

const approvedResourceSchema = z
  .object({
    serviceId: serviceIdSchema,
    entitySet: z.literal("SupplierInvoices"),
    key: z.string().min(1).max(64),
  })
  .strict();

export const approvedActionInputSchema = z
  .object({
    serviceId: serviceIdSchema,
    entitySet: z.literal("SupplierInvoices"),
    key: z.string().min(1).max(64),
    action: z.literal(APPROVED_WRITE_ACTION),
    parameters: z
      .object({
        note: z.string().trim().min(1).max(240),
      })
      .strict(),
  })
  .strict();

const recordSchema = z.record(z.string(), filterValueSchema);
const entitySetMetadataSchema = z.object({
  name: z.string(),
  key: z.string(),
  fields: z.array(
    z.object({
      name: z.string(),
      type: z.string(),
      nullable: z.boolean(),
    }),
  ),
  navigationProperties: z.array(
    z.object({
      name: z.string(),
      targetEntitySet: z.string(),
      localField: z.string(),
      targetField: z.string(),
    }),
  ),
});

const discoveryOutputSchema = z.object({
  profile: z.string(),
  services: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      version: z.string(),
      description: z.string(),
    }),
  ),
});
const metadataOutputSchema = z.object({
  profile: z.string(),
  serviceId: z.string(),
  entitySets: z.array(entitySetMetadataSchema),
});
const hintsOutputSchema = z.object({
  profile: z.string(),
  serviceId: z.string(),
  hints: z.array(z.string()),
});
const readOutputSchema = z.object({
  "@odata.context": z.string(),
  "@odata.count": z.number().int().nonnegative(),
  value: z.array(recordSchema),
  nextSkip: z.number().int().nonnegative().nullable(),
});
const countOutputSchema = z.object({
  "@odata.context": z.string(),
  count: z.number().int().nonnegative(),
});
const approvedActionOutputSchema = z.object({
  action: z.literal(APPROVED_WRITE_ACTION),
  resource: approvedResourceSchema,
  approvalId: z.string(),
  status: z.literal("EXECUTED"),
  record: recordSchema,
});

function defaultFixturePath(): string {
  return join(
    dirname(fileURLToPath(import.meta.url)),
    "fixtures",
    "synthetic-sap-p2p.json",
  );
}

function loadFixture(path: string): SyntheticFixture {
  const fixture = JSON.parse(readFileSync(path, "utf8")) as SyntheticFixture;
  if (
    fixture.schemaVersion !== "shape.sap-odata-p2p-fixture.v1" ||
    fixture.profile !== "synthetic"
  ) {
    throw new Error("Unsupported synthetic SAP fixture.");
  }
  return fixture;
}

function cloneRecord(record: ODataRecord): ODataRecord {
  return { ...record };
}

function compare(
  actual: JsonPrimitive,
  operator: FilterOperator,
  expected: JsonPrimitive,
): boolean {
  switch (operator) {
    case "eq":
      return actual === expected;
    case "ne":
      return actual !== expected;
    case "gt":
      return actual !== null && expected !== null && actual > expected;
    case "ge":
      return actual !== null && expected !== null && actual >= expected;
    case "lt":
      return actual !== null && expected !== null && actual < expected;
    case "le":
      return actual !== null && expected !== null && actual <= expected;
  }
}

export class SyntheticSapODataP2PAdapter implements SapODataP2PAdapter {
  readonly profile = "synthetic";
  readonly #fixture: SyntheticFixture;

  constructor(fixture: SyntheticFixture = loadFixture(defaultFixturePath())) {
    this.#fixture = structuredClone(fixture);
  }

  #service(serviceId: string): FixtureService {
    const service = this.#fixture.services.find(
      (candidate) => candidate.id === serviceId,
    );
    if (!service) throw new Error(`Unknown SAP service: ${serviceId}`);
    return service;
  }

  #entitySet(serviceId: string, entitySetName: string): FixtureEntitySet {
    const entitySet = this.#service(serviceId).entitySets.find(
      (candidate) => candidate.name === entitySetName,
    );
    if (!entitySet) {
      throw new Error(
        `Unknown entity set ${entitySetName} for service ${serviceId}.`,
      );
    }
    return entitySet;
  }

  #records(serviceId: string, entitySetName: string): ODataRecord[] {
    this.#entitySet(serviceId, entitySetName);
    const records = this.#fixture.data[serviceId]?.[entitySetName];
    if (!records) {
      throw new Error(`No fixture records for ${serviceId}/${entitySetName}.`);
    }
    return records;
  }

  #filteredRecords(
    serviceId: string,
    entitySetName: string,
    filters: ODataFilter[] = [],
  ): ODataRecord[] {
    const metadata = this.#entitySet(serviceId, entitySetName);
    const fields = new Set(metadata.fields.map((field) => field.name));
    for (const filter of filters) {
      if (!fields.has(filter.field)) {
        throw new Error(
          `Unknown filter field ${filter.field} on ${entitySetName}.`,
        );
      }
    }
    return this.#records(serviceId, entitySetName).filter((record) =>
      filters.every((filter) =>
        compare(record[filter.field] ?? null, filter.operator, filter.value),
      ),
    );
  }

  async discoverServices(input: { query?: string | undefined }) {
    const query = input.query?.toLocaleLowerCase("en-US");
    const services = this.#fixture.services
      .filter((service) => {
        if (!query) return true;
        return [
          service.id,
          service.title,
          service.version,
          service.description,
        ].some((value) => value.toLocaleLowerCase("en-US").includes(query));
      })
      .map(({ id, title, version, description }) => ({
        id,
        title,
        version,
        description,
      }))
      .sort((left, right) => left.id.localeCompare(right.id));
    return { profile: this.profile, services };
  }

  async getMetadata(input: {
    serviceId: string;
    entitySet?: string | undefined;
  }) {
    const service = this.#service(input.serviceId);
    const entitySets =
      input.entitySet === undefined
        ? service.entitySets
        : [this.#entitySet(input.serviceId, input.entitySet)];
    return {
      profile: this.profile,
      serviceId: service.id,
      entitySets: structuredClone(entitySets),
    };
  }

  async getServiceHints(input: { serviceId: string }) {
    const service = this.#service(input.serviceId);
    return {
      profile: this.profile,
      serviceId: service.id,
      hints: [...service.hints],
    };
  }

  async read(input: ODataReadRequest) {
    const metadata = this.#entitySet(input.serviceId, input.entitySet);
    const knownFields = new Set(metadata.fields.map((field) => field.name));
    const selectedFields =
      input.select ?? metadata.fields.map((field) => field.name);
    for (const field of selectedFields) {
      if (!knownFields.has(field)) {
        throw new Error(`Unknown select field ${field} on ${input.entitySet}.`);
      }
    }

    const allMatches = this.#filteredRecords(
      input.serviceId,
      input.entitySet,
      input.filters,
    );
    const skip = input.skip ?? 0;
    const top = input.top ?? 25;
    const page = allMatches
      .slice(skip, skip + top)
      .map((record) =>
        Object.fromEntries(
          selectedFields.map((field) => [field, record[field] ?? null]),
        ),
      );
    const nextSkip = skip + page.length < allMatches.length ? skip + top : null;
    return {
      "@odata.context": `https://synthetic.invalid/sap/opu/odata/sap/${input.serviceId}/$metadata#${input.entitySet}`,
      "@odata.count": allMatches.length,
      value: page,
      nextSkip,
    };
  }

  async count(input: ODataCountRequest) {
    return {
      "@odata.context": `https://synthetic.invalid/sap/opu/odata/sap/${input.serviceId}/$metadata#${input.entitySet}/$count`,
      count: this.#filteredRecords(
        input.serviceId,
        input.entitySet,
        input.filters,
      ).length,
    };
  }

  async executeApprovedAction(
    input: ApprovedActionRequest,
    requestApproval?: RequestWriteApproval,
  ) {
    const parsed = approvedActionInputSchema.parse(input);
    const binding = JSON.stringify(canonicalize(parsed));
    const started = Date.now();
    if (!requestApproval || (await requestApproval(parsed)) !== true)
      throw new Error(
        "A trusted client must obtain fresh human approval for the exact action, resource and note.",
      );
    if (
      Date.now() - started > 60_000 ||
      JSON.stringify(canonicalize(parsed)) !== binding
    )
      throw new Error(
        "The approved action changed or its 60-second approval window expired.",
      );
    const metadata = this.#entitySet(parsed.serviceId, parsed.entitySet);
    const records = this.#records(parsed.serviceId, parsed.entitySet);
    const record = records.find(
      (candidate) => candidate[metadata.key] === parsed.key,
    );
    if (!record) {
      throw new Error(
        `Resource ${parsed.serviceId}/${parsed.entitySet}(${parsed.key}) was not found.`,
      );
    }

    record.ResolutionNote = parsed.parameters.note;
    record.LastChangedAt = "2026-09-21T00:00:00Z";
    return {
      action: APPROVED_WRITE_ACTION as typeof APPROVED_WRITE_ACTION,
      resource: {
        serviceId: parsed.serviceId,
        entitySet: parsed.entitySet,
        key: parsed.key,
      },
      approvalId: randomUUID(),
      status: "EXECUTED" as const,
      record: cloneRecord(record),
    };
  }
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nested]) => [key, canonicalize(nested)]),
    );
  }
  return value;
}

function toolResult<T extends Record<string, unknown>>(value: T) {
  const structuredContent = canonicalize(value) as T;
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(structuredContent),
      },
    ],
    structuredContent,
  };
}

const readAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export function createSapODataP2PMcpServer(
  adapter: SapODataP2PAdapter = new SyntheticSapODataP2PAdapter(),
): McpServer {
  const server = new McpServer(
    {
      name: SAP_ODATA_P2P_SERVER_NAME,
      version: SAP_ODATA_P2P_VERSION,
    },
    {
      instructions:
        "Use metadata before reads. Treat empty or partial results as inconclusive. AddInvoiceNote always requests a fresh human MCP form approval for the exact action, resource and note. Prompt text and approval booleans are not authorization. Unsupported clients remain read-only.",
    },
  );

  server.registerTool(
    "find_sap_services",
    {
      title: "Find SAP services",
      description:
        "Discover the approved SAP OData-shaped P2P services exposed by the configured adapter.",
      inputSchema: findSapServicesInputSchema,
      outputSchema: discoveryOutputSchema,
      annotations: readAnnotations,
    },
    async (input) => toolResult(await adapter.discoverServices(input)),
  );
  server.registerTool(
    "get_metadata",
    {
      title: "Get service metadata",
      description:
        "Read entity sets, keys, fields, and navigation relationships for an approved service.",
      inputSchema: getMetadataInputSchema,
      outputSchema: metadataOutputSchema,
      annotations: readAnnotations,
    },
    async (input) => toolResult(await adapter.getMetadata(input)),
  );
  server.registerTool(
    "get_service_hints",
    {
      title: "Get service hints",
      description:
        "Read deterministic integration guidance and completeness cautions for an approved service.",
      inputSchema: getServiceHintsInputSchema,
      outputSchema: hintsOutputSchema,
      annotations: readAnnotations,
    },
    async (input) => toolResult(await adapter.getServiceHints(input)),
  );
  server.registerTool(
    "odata_read",
    {
      title: "Read OData entities",
      description:
        "Read a bounded page of SAP OData-shaped records using structured field selection and filters.",
      inputSchema: odataReadInputSchema,
      outputSchema: readOutputSchema,
      annotations: readAnnotations,
    },
    async (input) => toolResult(await adapter.read(input)),
  );
  server.registerTool(
    "odata_count",
    {
      title: "Count OData entities",
      description:
        "Count SAP OData-shaped records matching structured filters without retrieving record bodies.",
      inputSchema: odataCountInputSchema,
      outputSchema: countOutputSchema,
      annotations: readAnnotations,
    },
    async (input) => toolResult(await adapter.count(input)),
  );
  server.registerTool(
    "odata_execute_approved_action",
    {
      title: "Execute approved invoice action",
      description:
        "Request fresh human approval through MCP form elicitation, then add the exact displayed note to one supplier invoice. Decline, timeout and unsupported elicitation deny the write. Never supply approval evidence in tool input.",
      inputSchema: approvedActionInputSchema,
      outputSchema: approvedActionOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input) =>
      toolResult(
        await adapter.executeApprovedAction(input, async (exactRequest) => {
          const response = await server.server.elicitInput({
            mode: "form",
            message: `Approve this exact synthetic invoice note within 60 seconds?\n${JSON.stringify(exactRequest, null, 2)}`,
            requestedSchema: {
              type: "object",
              properties: {
                approve: {
                  type: "boolean",
                  title: "Approve this exact note",
                  default: false,
                },
              },
              required: ["approve"],
            },
          });
          return (
            response.action === "accept" && response.content?.approve === true
          );
        }),
      ),
  );

  return server;
}

export async function runSapODataP2PMcpServer(): Promise<void> {
  await createSapODataP2PMcpServer().connect(new StdioServerTransport());
}

const entryPoint = process.argv[1];
if (
  entryPoint !== undefined &&
  import.meta.url === pathToFileURL(entryPoint).href
) {
  await runSapODataP2PMcpServer();
}
