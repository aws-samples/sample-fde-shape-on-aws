import type { RecordType } from "@aws-sdk/client-agent-registry";

import { ShapeError } from "../errors.js";
import type { CustomerBaseline } from "../types/index.js";
import {
  createRegistryConsumer,
  type ApprovedRegistryRecordSummary,
  type DefaultAgentRegistryClientConfig,
  type RegistryConsumer,
} from "./adapter.js";

export interface CustomerRegistryRecordObservation {
  recordId: string;
  name: string;
  recordType: RecordType;
  recordVersion: string;
  status: "APPROVED";
  displayName?: string;
  description?: string;
}

export interface CustomerRegistryObservation {
  source: "CUSTOMER_AGENT_REGISTRY";
  catalog: CustomerBaseline["customerCatalogs"][number];
  records: CustomerRegistryRecordObservation[];
}

export interface ObserveCustomerRegistryOptions {
  registryId?: string;
  catalogAlias: string;
  authorization: "AWS_IAM";
  pageSize?: number;
  clientConfig?: DefaultAgentRegistryClientConfig;
  consumer?: Pick<RegistryConsumer, "list">;
}

function supportedRecordType(
  recordType: RecordType,
): CustomerBaseline["customerCatalogs"][number]["recordTypes"][number] {
  if (
    recordType === "AGENT" ||
    recordType === "CUSTOM" ||
    recordType === "GATEWAY" ||
    recordType === "MCP" ||
    recordType === "SKILL"
  ) {
    return recordType;
  }
  throw new ShapeError(
    "E_SCHEMA_INVALID",
    "Customer Agent Registry returned an unsupported record type.",
  );
}

/**
 * Reads approved records from an optional customer-owned Registry. The caller
 * supplies the customer-authorized AWS identity through the normal SDK chain.
 * No record or identifier is copied to a partner-side store.
 */
export async function observeCustomerRegistry(
  options: ObserveCustomerRegistryOptions,
): Promise<CustomerRegistryObservation | undefined> {
  if (!options.registryId) return undefined;
  if (options.pageSize !== undefined && options.pageSize < 1) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "Customer Registry page size must be positive.",
    );
  }

  const consumer =
    options.consumer ?? createRegistryConsumer(options.clientConfig ?? {});
  const records: ApprovedRegistryRecordSummary[] = [];
  let nextToken: string | undefined;
  do {
    const page = await consumer.list({
      registryId: options.registryId,
      maxResults: options.pageSize ?? 100,
      ...(nextToken === undefined ? {} : { nextToken }),
    });
    records.push(...page.records);
    nextToken = page.nextToken;
  } while (nextToken !== undefined);

  records.sort(
    (left, right) =>
      left.name.localeCompare(right.name) ||
      left.recordVersion.localeCompare(right.recordVersion) ||
      left.recordId.localeCompare(right.recordId),
  );
  const recordTypes = [
    ...new Set(records.map((record) => supportedRecordType(record.recordType))),
  ].sort();

  return {
    source: "CUSTOMER_AGENT_REGISTRY",
    catalog: {
      alias: options.catalogAlias,
      type: "AGENT_REGISTRY",
      authorization: options.authorization,
      approvedRecordCount: records.length,
      recordTypes,
      confidence: "OBSERVED",
    },
    records: records.map((record) => ({
      recordId: record.recordId,
      name: record.name,
      recordType: record.recordType,
      recordVersion: record.recordVersion,
      status: "APPROVED",
      ...(record.displayName === undefined
        ? {}
        : { displayName: record.displayName }),
      ...(record.description === undefined
        ? {}
        : { description: record.description }),
    })),
  };
}
