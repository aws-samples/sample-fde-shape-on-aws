import { describe, expect, it, vi } from "vitest";

import {
  inspectCustomer,
  observeCustomerRegistry,
  type ApprovedRegistryRecordSummary,
} from "../../packages/core/dist/index.js";

const approvedSkill: ApprovedRegistryRecordSummary = {
  recordId: "customer-record-skill",
  name: "customer.skill.invoice-review",
  recordType: "SKILL",
  recordVersion: "2.1.0",
  status: "APPROVED",
};
const approvedGateway: ApprovedRegistryRecordSummary = {
  recordId: "customer-record-gateway",
  name: "customer.gateway.finance-tools",
  recordType: "GATEWAY",
  recordVersion: "1.0.0",
  status: "APPROVED",
};

describe("optional customer Agent Registry observation", () => {
  it("does nothing when the customer has no Registry configured", async () => {
    const list = vi.fn();
    const observation = await observeCustomerRegistry({
      catalogAlias: "customer-catalog",
      authorization: "AWS_IAM",
      consumer: { list },
    });

    expect(observation).toBeUndefined();
    expect(list).not.toHaveBeenCalled();
  });

  it("paginates approved customer records and emits only a local catalog summary", async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({ records: [], nextToken: "next-page" })
      .mockResolvedValueOnce({
        records: [approvedSkill, approvedGateway],
      });

    const observation = await observeCustomerRegistry({
      registryId: "customer-registry",
      catalogAlias: "customer-catalog",
      authorization: "AWS_IAM",
      pageSize: 25,
      consumer: { list },
    });

    expect(list).toHaveBeenCalledTimes(2);
    expect(observation?.catalog).toEqual({
      alias: "customer-catalog",
      type: "AGENT_REGISTRY",
      authorization: "AWS_IAM",
      approvedRecordCount: 2,
      recordTypes: ["GATEWAY", "SKILL"],
      confidence: "OBSERVED",
    });
    expect(observation?.records).toEqual([approvedGateway, approvedSkill]);
    expect(JSON.stringify(observation?.catalog)).not.toContain(
      "customer-record",
    );
    expect(JSON.stringify(observation?.catalog)).not.toContain("finance-tools");
  });

  it("changes customer-local discovery context without changing partner authority", async () => {
    const observation = await observeCustomerRegistry({
      registryId: "customer-registry",
      catalogAlias: "customer-catalog",
      authorization: "AWS_IAM",
      consumer: {
        list: vi.fn().mockResolvedValue({
          records: [approvedSkill, approvedGateway],
        }),
      },
    });
    if (!observation)
      throw new Error("Expected customer Registry observation.");

    const withoutCatalog = inspectCustomer({
      repoRoot: ".",
      allowlist: ["package.json"],
      confirmedByAlias: "platform-owner",
      useCaseAlias: "invoice-review",
    });
    const withCatalog = inspectCustomer({
      repoRoot: ".",
      allowlist: ["package.json"],
      confirmedByAlias: "platform-owner",
      useCaseAlias: "invoice-review",
      declared: {
        customerCatalogs: [observation.catalog],
      },
    });

    expect(withoutCatalog.customerCatalogs).toEqual([]);
    expect(withCatalog.customerCatalogs).toEqual([observation.catalog]);
    expect(withCatalog).not.toHaveProperty("publisher");
    expect(withCatalog).not.toHaveProperty("publicationRights");
  });
});
