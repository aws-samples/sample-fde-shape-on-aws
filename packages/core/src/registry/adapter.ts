import {
  AgentRegistryClient,
  BatchGetDiscoverableRegistryRecordCommand,
  ListDiscoverableRegistryRecordsCommand,
  type AgentRegistryClientConfig,
  type BatchGetDiscoverableRegistryRecordErrorCode,
  type Descriptors,
  type DiscoverableRegistryRecordSummary,
  type RecordType,
  type RegistryRecordFilter,
  type RegistryRecordSummary,
} from "@aws-sdk/client-agent-registry";
import {
  AgentRegistryControlClient,
  CreateRegistryRecordCommand,
  GetRegistryRecordCommand,
  SubmitRegistryRecordForApprovalCommand,
  UpdateRegistryRecordCommand,
  UpdateRegistryRecordStatusCommand,
  type AgentRegistryControlClientConfig,
  type RegistryRecordStatus,
  type UpdatedDescriptors,
} from "@aws-sdk/client-agent-registry-control";

import { canonicalizeJson } from "../canonical/index.js";
import { ShapeError } from "../errors.js";
import { UUID_NAMESPACE_URL, uuidV5 } from "../ids/index.js";
import type { JsonValue } from "../types/index.js";
import type { SerializedRegistryRecord } from "./serialization.js";

export type DefaultAgentRegistryClientConfig = Omit<
  AgentRegistryClientConfig,
  "credentials" | "endpoint"
> & {
  credentials?: never;
  endpoint?: never;
};

export type DefaultAgentRegistryControlClientConfig = Omit<
  AgentRegistryControlClientConfig,
  "credentials" | "endpoint"
> & {
  credentials?: never;
  endpoint?: never;
};

export interface RegistryRecordStatusView {
  recordId: string;
  status: RegistryRecordStatus;
  updatedAt?: Date;
}

export interface ApprovedRegistryRecordSummary {
  recordId: string;
  name: string;
  recordType: RecordType;
  recordVersion: string;
  status: "APPROVED";
  displayName?: string;
  description?: string;
  descriptorTypes?: string[];
}

export interface ApprovedRegistryRecord extends Omit<
  ApprovedRegistryRecordSummary,
  "descriptorTypes"
> {
  descriptors: Descriptors;
}

export interface BatchGetApprovedRecordsResult {
  records: ApprovedRegistryRecord[];
  errors: Array<{
    recordId: string;
    errorCode: BatchGetDiscoverableRegistryRecordErrorCode;
  }>;
}

export interface RegistryPollOptions {
  intervalMs?: number;
  timeoutMs?: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

const FAILED_STATUSES = new Set<RegistryRecordStatus>([
  "CREATE_FAILED",
  "UPDATE_FAILED",
]);

function assertDefaultCredentialConfig(config: object): void {
  if (
    Object.prototype.hasOwnProperty.call(config, "credentials") ||
    Object.prototype.hasOwnProperty.call(config, "endpoint")
  ) {
    throw new ShapeError(
      "E_BOUNDARY_VIOLATION",
      "Registry clients must use the AWS SDK credential chain and service endpoint resolution.",
    );
  }
}

function required<T>(
  value: T | null | undefined,
  field: string,
): NonNullable<T> {
  if (value === null || value === undefined) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      `Agent Registry response omitted required field ${field}.`,
    );
  }
  return value;
}

function approvedSummary(
  record: DiscoverableRegistryRecordSummary,
): ApprovedRegistryRecordSummary {
  if (record.status !== "APPROVED") {
    throw new ShapeError(
      "E_CONFLICT",
      "The discoverable data plane returned a record that is not approved.",
    );
  }
  return {
    recordId: required(record.recordId, "recordId"),
    name: required(record.name, "name"),
    recordType: required(record.recordType, "recordType"),
    recordVersion: required(record.recordVersion, "recordVersion"),
    status: "APPROVED",
    ...(record.displayName === undefined
      ? {}
      : { displayName: record.displayName }),
    ...(record.description === undefined
      ? {}
      : { description: record.description }),
    ...(record.descriptorTypes === undefined
      ? {}
      : { descriptorTypes: [...record.descriptorTypes] }),
  };
}

function approvedRecord(record: RegistryRecordSummary): ApprovedRegistryRecord {
  const summary = approvedSummary(record);
  return {
    recordId: summary.recordId,
    name: summary.name,
    recordType: summary.recordType,
    recordVersion: summary.recordVersion,
    status: "APPROVED",
    descriptors: required(record.descriptors, "descriptors"),
    ...(summary.displayName === undefined
      ? {}
      : { displayName: summary.displayName }),
    ...(summary.description === undefined
      ? {}
      : { description: summary.description }),
  };
}

function updatedDescriptors(
  descriptors: SerializedRegistryRecord["descriptors"],
): UpdatedDescriptors {
  if (descriptors.custom) {
    return {
      optionalValue: {
        custom: {
          optionalValue: {
            data: { optionalValue: required(descriptors.custom.data, "data") },
          },
        },
      },
    };
  }
  if (descriptors.a2aAgentCard) {
    const descriptor = descriptors.a2aAgentCard;
    return {
      optionalValue: {
        a2aAgentCard: {
          optionalValue: {
            ...(descriptor.data === undefined
              ? {}
              : { data: { optionalValue: descriptor.data } }),
            ...(descriptor.dataSchemaVersion === undefined
              ? {}
              : {
                  dataSchemaVersion: {
                    optionalValue: descriptor.dataSchemaVersion,
                  },
                }),
            ...(descriptor.source === undefined
              ? {}
              : { source: { optionalValue: descriptor.source } }),
          },
        },
      },
    };
  }
  if (descriptors.mcpServer) {
    const descriptor = descriptors.mcpServer;
    return {
      optionalValue: {
        mcpServer: {
          optionalValue: {
            ...(descriptor.data === undefined
              ? {}
              : { data: { optionalValue: descriptor.data } }),
            ...(descriptor.dataSchemaVersion === undefined
              ? {}
              : {
                  dataSchemaVersion: {
                    optionalValue: descriptor.dataSchemaVersion,
                  },
                }),
            ...(descriptor.source === undefined
              ? {}
              : { source: { optionalValue: descriptor.source } }),
            ...(descriptor.additionalData?.tools === undefined
              ? {}
              : {
                  additionalData: {
                    optionalValue: {
                      tools: {
                        optionalValue: {
                          ...(descriptor.additionalData.tools.data === undefined
                            ? {}
                            : {
                                data: {
                                  optionalValue:
                                    descriptor.additionalData.tools.data,
                                },
                              }),
                          ...(descriptor.additionalData.tools
                            .dataSchemaVersion === undefined
                            ? {}
                            : {
                                dataSchemaVersion: {
                                  optionalValue:
                                    descriptor.additionalData.tools
                                      .dataSchemaVersion,
                                },
                              }),
                        },
                      },
                    },
                  },
                }),
          },
        },
      },
    };
  }
  if (descriptors.agentSkillsDefinition) {
    const descriptor = descriptors.agentSkillsDefinition;
    return {
      optionalValue: {
        agentSkillsDefinition: {
          optionalValue: {
            ...(descriptor.data === undefined
              ? {}
              : { data: { optionalValue: descriptor.data } }),
            ...(descriptor.dataSchemaVersion === undefined
              ? {}
              : {
                  dataSchemaVersion: {
                    optionalValue: descriptor.dataSchemaVersion,
                  },
                }),
            ...(descriptor.additionalData?.skillMd === undefined
              ? {}
              : {
                  additionalData: {
                    optionalValue: {
                      skillMd: {
                        optionalValue: {
                          ...(descriptor.additionalData.skillMd.data ===
                          undefined
                            ? {}
                            : {
                                data: {
                                  optionalValue:
                                    descriptor.additionalData.skillMd.data,
                                },
                              }),
                          ...(descriptor.additionalData.skillMd
                            .dataSchemaVersion === undefined
                            ? {}
                            : {
                                dataSchemaVersion: {
                                  optionalValue:
                                    descriptor.additionalData.skillMd
                                      .dataSchemaVersion,
                                },
                              }),
                          ...(descriptor.additionalData.skillMd.source ===
                          undefined
                            ? {}
                            : {
                                source: {
                                  optionalValue:
                                    descriptor.additionalData.skillMd.source,
                                },
                              }),
                        },
                      },
                    },
                  },
                }),
          },
        },
      },
    };
  }
  throw new ShapeError(
    "E_SCHEMA_INVALID",
    "Serialized record does not contain a supported authored descriptor.",
  );
}

function recordIdFromArn(recordArn: string): string {
  const recordId = recordArn.split(/[/:]/).at(-1);
  return required(recordId, "recordId");
}

async function defaultSleep(milliseconds: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

async function waitForStatus(
  client: AgentRegistryControlClient,
  registryId: string,
  recordId: string,
  accepted: ReadonlySet<RegistryRecordStatus>,
  options: RegistryPollOptions,
): Promise<RegistryRecordStatusView> {
  const intervalMs = options.intervalMs ?? 1_000;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  if (intervalMs < 0 || timeoutMs < 0) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "Registry polling intervals cannot be negative.",
    );
  }

  const deadline = now() + timeoutMs;
  while (true) {
    const response = await client.send(
      new GetRegistryRecordCommand({ registryId, recordId }),
    );
    const status = required(response.status, "status");
    if (accepted.has(status)) {
      return {
        recordId: required(response.recordId, "recordId"),
        status,
        ...(response.updatedAt === undefined
          ? {}
          : { updatedAt: response.updatedAt }),
      };
    }
    if (FAILED_STATUSES.has(status)) {
      throw new ShapeError(
        "E_CONFLICT",
        `Agent Registry asynchronous operation ended in ${status}.`,
      );
    }
    if (now() >= deadline) {
      throw new ShapeError(
        "E_CONFLICT",
        "Timed out waiting for the Agent Registry record status.",
        { status },
      );
    }
    await sleep(intervalMs);
  }
}

export function createAgentRegistryClient(
  config: DefaultAgentRegistryClientConfig = {},
): AgentRegistryClient {
  assertDefaultCredentialConfig(config);
  return new AgentRegistryClient(config);
}

export function createAgentRegistryControlClient(
  config: DefaultAgentRegistryControlClientConfig = {},
): AgentRegistryControlClient {
  assertDefaultCredentialConfig(config);
  return new AgentRegistryControlClient(config);
}

export class RegistryPublisher {
  constructor(private readonly client: AgentRegistryControlClient) {}

  async create(
    registryId: string,
    record: SerializedRegistryRecord,
  ): Promise<RegistryRecordStatusView & { recordArn: string }> {
    const response = await this.client.send(
      new CreateRegistryRecordCommand({
        registryId,
        name: record.name,
        displayName: record.displayName,
        description: record.description,
        recordType: record.recordType,
        descriptors: record.descriptors,
        recordVersion: record.recordVersion,
        tags: record.tags,
        clientToken: uuidV5(
          canonicalizeJson({
            registryId,
            name: record.name,
            version: record.recordVersion,
          }),
          UUID_NAMESPACE_URL,
        ),
      }),
    );
    const recordArn = required(response.recordArn, "recordArn");
    return {
      recordArn,
      recordId: recordIdFromArn(recordArn),
      status: required(response.status, "status"),
    };
  }

  async update(
    registryId: string,
    recordId: string,
    record: SerializedRegistryRecord,
  ): Promise<RegistryRecordStatusView> {
    const response = await this.client.send(
      new UpdateRegistryRecordCommand({
        registryId,
        recordId,
        name: record.name,
        displayName: { optionalValue: record.displayName },
        description: { optionalValue: record.description },
        recordType: record.recordType,
        descriptors: updatedDescriptors(record.descriptors),
        recordVersion: record.recordVersion,
      }),
    );
    return {
      recordId: required(response.recordId, "recordId"),
      status: required(response.status, "status"),
      updatedAt: required(response.updatedAt, "updatedAt"),
    };
  }

  async submit(
    registryId: string,
    recordId: string,
  ): Promise<RegistryRecordStatusView> {
    const response = await this.client.send(
      new SubmitRegistryRecordForApprovalCommand({ registryId, recordId }),
    );
    return {
      recordId: required(response.recordId, "recordId"),
      status: required(response.status, "status"),
      updatedAt: required(response.updatedAt, "updatedAt"),
    };
  }

  waitForStatus(
    registryId: string,
    recordId: string,
    acceptedStatuses: readonly RegistryRecordStatus[],
    options: RegistryPollOptions = {},
  ): Promise<RegistryRecordStatusView> {
    return waitForStatus(
      this.client,
      registryId,
      recordId,
      new Set(acceptedStatuses),
      options,
    );
  }
}

export class RegistryCurator {
  constructor(private readonly client: AgentRegistryControlClient) {}

  async approve(
    registryId: string,
    recordId: string,
    statusReason: string,
  ): Promise<RegistryRecordStatusView> {
    const current = await waitForStatus(
      this.client,
      registryId,
      recordId,
      new Set(["PENDING_APPROVAL"]),
      { timeoutMs: 0 },
    );
    if (current.status !== "PENDING_APPROVAL") {
      throw new ShapeError(
        "E_CONFLICT",
        "Only a pending record can be approved.",
      );
    }
    const response = await this.client.send(
      new UpdateRegistryRecordStatusCommand({
        registryId,
        recordId,
        status: "APPROVED",
        statusReason,
      }),
    );
    return {
      recordId: required(response.recordId, "recordId"),
      status: required(response.status, "status"),
      updatedAt: required(response.updatedAt, "updatedAt"),
    };
  }

  waitForStatus(
    registryId: string,
    recordId: string,
    acceptedStatuses: readonly RegistryRecordStatus[],
    options: RegistryPollOptions = {},
  ): Promise<RegistryRecordStatusView> {
    return waitForStatus(
      this.client,
      registryId,
      recordId,
      new Set(acceptedStatuses),
      options,
    );
  }
}

export class RegistryConsumer {
  constructor(private readonly client: AgentRegistryClient) {}

  async list(input: {
    registryId: string;
    maxResults?: number;
    nextToken?: string;
    filters?: RegistryRecordFilter[];
  }): Promise<{
    records: ApprovedRegistryRecordSummary[];
    nextToken?: string;
  }> {
    const response = await this.client.send(
      new ListDiscoverableRegistryRecordsCommand({
        registryId: input.registryId,
        ...(input.maxResults === undefined
          ? {}
          : { maxResults: input.maxResults }),
        ...(input.nextToken === undefined
          ? {}
          : { nextToken: input.nextToken }),
        ...(input.filters === undefined ? {} : { filters: input.filters }),
      }),
    );
    return {
      records: (response.registryRecords ?? []).map(approvedSummary),
      ...(response.nextToken === undefined
        ? {}
        : { nextToken: response.nextToken }),
    };
  }

  async batchGet(
    registryId: string,
    recordIds: readonly string[],
  ): Promise<BatchGetApprovedRecordsResult> {
    if (recordIds.length === 0 || recordIds.length > 100) {
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "Batch retrieval requires between 1 and 100 record IDs.",
      );
    }
    const response = await this.client.send(
      new BatchGetDiscoverableRegistryRecordCommand({
        entries: [{ registryId, recordIds: [...recordIds] }],
      }),
    );
    return {
      records: (response.registryRecords ?? []).map(approvedRecord),
      errors: (response.errors ?? []).map((error) => ({
        recordId: required(error.recordId, "recordId"),
        errorCode: required(error.errorCode, "errorCode"),
      })),
    };
  }

  async findExact(input: {
    registryId: string;
    name: string;
    recordVersion: string;
    pageSize?: number;
  }): Promise<ApprovedRegistryRecord | undefined> {
    let nextToken: string | undefined;
    do {
      const page = await this.list({
        registryId: input.registryId,
        maxResults: input.pageSize ?? 100,
        ...(nextToken === undefined ? {} : { nextToken }),
      });
      const matches = page.records.filter(
        (record) =>
          record.name === input.name &&
          record.recordVersion === input.recordVersion,
      );
      if (matches.length > 1) {
        throw new ShapeError(
          "E_CONFLICT",
          "Agent Registry returned multiple approved records for one exact name and version.",
        );
      }
      const match = matches[0];
      if (match) {
        const result = await this.batchGet(input.registryId, [match.recordId]);
        if (result.errors.length > 0 || result.records.length !== 1) {
          throw new ShapeError(
            "E_CONFLICT",
            "The exact approved Registry record could not be retrieved.",
          );
        }
        return result.records[0];
      }
      nextToken = page.nextToken;
    } while (nextToken !== undefined);
    return undefined;
  }

  async waitUntilDiscoverable(
    input: {
      registryId: string;
      name: string;
      recordVersion: string;
      pageSize?: number;
    },
    options: RegistryPollOptions = {},
  ): Promise<ApprovedRegistryRecord> {
    const intervalMs = options.intervalMs ?? 1_000;
    const timeoutMs = options.timeoutMs ?? 60_000;
    const now = options.now ?? Date.now;
    const sleep = options.sleep ?? defaultSleep;
    const deadline = now() + timeoutMs;
    while (true) {
      const record = await this.findExact(input);
      if (record) return record;
      if (now() >= deadline) {
        throw new ShapeError(
          "E_CONFLICT",
          "Timed out waiting for the approved record to become discoverable.",
        );
      }
      await sleep(intervalMs);
    }
  }
}

export function createRegistryConsumer(
  config: DefaultAgentRegistryClientConfig = {},
): RegistryConsumer {
  return new RegistryConsumer(createAgentRegistryClient(config));
}

export function createRegistryPublisher(
  config: DefaultAgentRegistryControlClientConfig = {},
): RegistryPublisher {
  return new RegistryPublisher(createAgentRegistryControlClient(config));
}

export function createRegistryCurator(
  config: DefaultAgentRegistryControlClientConfig = {},
): RegistryCurator {
  return new RegistryCurator(createAgentRegistryControlClient(config));
}
