import { AgentRegistryClient } from "@aws-sdk/client-agent-registry";
import {
  AgentRegistryControlClient,
  GetRegistryRecordCommand,
  UpdateRegistryRecordStatusCommand,
} from "@aws-sdk/client-agent-registry-control";
import { describe, expect, it, vi } from "vitest";

import {
  RegistryConsumer,
  RegistryCurator,
  RegistryPublisher,
} from "../../packages/core/dist/index.js";

const timestamp = new Date("2026-09-21T18:00:00Z");

describe("M3 Registry adapters", () => {
  it("keeps consumer, publisher, and curator capabilities separate", () => {
    const dataClient = {} as AgentRegistryClient;
    const controlClient = {} as AgentRegistryControlClient;
    const consumer = new RegistryConsumer(dataClient);
    const publisher = new RegistryPublisher(controlClient);
    const curator = new RegistryCurator(controlClient);

    expect("create" in consumer).toBe(false);
    expect("submit" in consumer).toBe(false);
    expect("approve" in consumer).toBe(false);
    expect("approve" in publisher).toBe(false);
    expect("create" in curator).toBe(false);
  });

  it("never presents an unapproved data-plane record as approved", async () => {
    const client = {
      send: vi.fn(async () => ({
        registryRecords: [
          {
            registryArn: "partner-registry",
            recordArn: "partner-record",
            recordId: "record-1",
            name: "shape.skill.invoice-review",
            recordType: "SKILL",
            recordVersion: "1.0.0",
            status: "DRAFT",
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        ],
      })),
    } as unknown as AgentRegistryClient;

    await expect(
      new RegistryConsumer(client).list({ registryId: "partner-registry" }),
    ).rejects.toMatchObject({ code: "E_CONFLICT" });
  });

  it("resolves an exact approved name and version through list and batch-get", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        registryRecords: [
          {
            registryArn: "partner-registry",
            recordArn: "partner-record",
            recordId: "record-1",
            name: "shape.skill.invoice-review",
            recordType: "SKILL",
            recordVersion: "1.2.0",
            status: "APPROVED",
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        ],
      })
      .mockResolvedValueOnce({
        registryRecords: [
          {
            registryArn: "partner-registry",
            recordArn: "partner-record",
            recordId: "record-1",
            name: "shape.skill.invoice-review",
            recordType: "SKILL",
            recordVersion: "1.2.0",
            status: "APPROVED",
            descriptors: {
              agentSkillsDefinition: { data: '{"name":"invoice-review"}' },
            },
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        ],
        errors: [],
      });
    const client = { send } as unknown as AgentRegistryClient;

    const record = await new RegistryConsumer(client).findExact({
      registryId: "partner-registry",
      name: "shape.skill.invoice-review",
      recordVersion: "1.2.0",
    });

    expect(record).toMatchObject({
      name: "shape.skill.invoice-review",
      recordVersion: "1.2.0",
      status: "APPROVED",
    });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("surfaces asynchronous create failure and approves only pending records", async () => {
    const failedClient = {
      send: vi.fn(async () => ({
        recordId: "record-1",
        status: "CREATE_FAILED",
        updatedAt: timestamp,
      })),
    } as unknown as AgentRegistryControlClient;
    await expect(
      new RegistryPublisher(failedClient).waitForStatus(
        "partner-registry",
        "record-1",
        ["DRAFT"],
        { timeoutMs: 0 },
      ),
    ).rejects.toMatchObject({ code: "E_CONFLICT" });

    const send = vi.fn(async (command: unknown) => {
      if (command instanceof GetRegistryRecordCommand) {
        return {
          recordId: "record-1",
          status: "PENDING_APPROVAL",
          updatedAt: timestamp,
        };
      }
      if (command instanceof UpdateRegistryRecordStatusCommand) {
        expect(command.input.status).toBe("APPROVED");
        return {
          recordId: "record-1",
          status: "APPROVED",
          statusReason: "Mechanical publication checks passed.",
          updatedAt: timestamp,
        };
      }
      throw new Error("Unexpected command");
    });
    const curator = new RegistryCurator({
      send,
    } as unknown as AgentRegistryControlClient);
    await expect(
      curator.approve(
        "partner-registry",
        "record-1",
        "Mechanical publication checks passed.",
      ),
    ).resolves.toMatchObject({ status: "APPROVED" });
  });
});
