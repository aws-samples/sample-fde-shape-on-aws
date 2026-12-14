import { describe, expect, it } from "vitest";

import {
  aggregatePortfolioEvidence,
  assertPartnerLifecycleEvent,
  createPartnerEvent,
  derivePromotedEvent,
  deriveRediscoveredEvent,
  type PartnerEventInput,
  type PartnerLifecycleEvent,
} from "../../packages/core/dist/index.js";

function event(input: PartnerEventInput): PartnerLifecycleEvent {
  return createPartnerEvent(input);
}

describe("M7 lifecycle and evidence review", () => {
  it("derives stable event IDs from canonical bodies and rejects body tampering", () => {
    const body: PartnerEventInput = {
      eventType: "SHAPE.AssetActivated",
      occurredAt: "2026-09-27T20:00:00Z",
      assetRef: "skill.invoice-triage@1.2.0",
      podAlias: "pod-north",
      engagementRef: "eng-a1b2c3d4",
      source: "SHAPE_CLI",
      activationMode: "EXTEND",
    };
    const reordered = {
      activationMode: body.activationMode,
      source: body.source,
      engagementRef: body.engagementRef,
      podAlias: body.podAlias,
      assetRef: body.assetRef,
      occurredAt: body.occurredAt,
      eventType: body.eventType,
    } as PartnerEventInput;

    const first = event(body);
    const second = event(reordered);
    expect(second.eventId).toBe(first.eventId);
    expect(() =>
      assertPartnerLifecycleEvent({
        ...first,
        occurredAt: "2026-09-27T20:00:01Z",
      }),
    ).toThrow(/canonical event body/);
  });

  it("enforces event-specific schema fields and rejects unknown properties", () => {
    const fetched = event({
      eventType: "SHAPE.AssetFetched",
      occurredAt: "2026-09-27T20:00:00Z",
      assetRef: "skill.invoice-triage@1.2.0",
      podAlias: "pod-north",
      engagementRef: "eng-a1b2c3d4",
      source: "SHAPE_MCP",
    });

    expect(() =>
      assertPartnerLifecycleEvent({
        ...fetched,
        activationMode: "EXTEND",
      }),
    ).toThrow(/Only activation events/);
    expect(() =>
      assertPartnerLifecycleEvent({
        ...fetched,
        extra: "not-in-shape.events.v1",
      } as PartnerLifecycleEvent),
    ).toThrow(/does not match shape.events.v1/);
  });

  it("derives promotion and rediscovery only for the approved exact version", () => {
    const fact = {
      assetRef: "skill.invoice-triage@1.2.0",
      occurredAt: "2026-09-27T20:00:00Z",
      podAlias: "pod-north",
      engagementRef: "eng-a1b2c3d4",
      source: "SHAPE_CLI" as const,
      status: "APPROVED" as const,
      recordVersion: "1.2.0",
    };

    const promoted = derivePromotedEvent(fact);
    const rediscovered = deriveRediscoveredEvent({
      ...fact,
      podAlias: "pod-south",
      engagementRef: "eng-b2c3d4e5",
      source: "SHAPE_MCP",
    });
    expect(promoted.eventType).toBe("SHAPE.AssetPromoted");
    expect(rediscovered.eventType).toBe("SHAPE.AssetRediscovered");
    expect(rediscovered.eventId).not.toBe(promoted.eventId);
    expect(() =>
      derivePromotedEvent({ ...fact, recordVersion: "1.1.0" }),
    ).toThrow(/exact asset reference/);
  });

  it("deduplicates identical event IDs and rejects conflicting reuse", () => {
    const activated = event({
      eventType: "SHAPE.AssetActivated",
      occurredAt: "2026-09-27T20:00:00Z",
      assetRef: "skill.invoice-triage@1.2.0",
      podAlias: "pod-north",
      engagementRef: "eng-a1b2c3d4",
      source: "SHAPE_CLI",
      activationMode: "EXTEND",
    });

    expect(
      aggregatePortfolioEvidence([activated, activated]).assets[0]?.lifecycle
        .activated,
    ).toBe(1);
    expect(() =>
      aggregatePortfolioEvidence([
        activated,
        { ...activated, engagementRef: "eng-b2c3d4e5" },
      ]),
    ).toThrow(/event ID identifies multiple event bodies/);
  });

  it("computes reuse per exact version from activation facts only", () => {
    const events = [
      event({
        eventType: "SHAPE.AssetActivated",
        occurredAt: "2026-09-27T20:00:00Z",
        assetRef: "skill.invoice-triage@1.0.0",
        podAlias: "pod-north",
        engagementRef: "eng-a1b2c3d4",
        source: "SHAPE_CLI",
        activationMode: "EXTEND",
      }),
      event({
        eventType: "SHAPE.AssetActivated",
        occurredAt: "2026-09-27T20:05:00Z",
        assetRef: "skill.invoice-triage@1.1.0",
        podAlias: "pod-south",
        engagementRef: "eng-b2c3d4e5",
        source: "SHAPE_CLI",
        activationMode: "ADAPT",
      }),
      event({
        eventType: "SHAPE.AssetFetched",
        occurredAt: "2026-09-27T20:10:00Z",
        assetRef: "skill.invoice-triage@1.0.0",
        podAlias: "pod-west",
        engagementRef: "eng-c3d4e5f6",
        source: "SHAPE_MCP",
      }),
    ];

    const versions = aggregatePortfolioEvidence(events).assets[0]?.versions;
    expect(versions).toEqual([
      expect.objectContaining({
        version: "1.0.0",
        distinctPods: 1,
        distinctEngagements: 1,
        reused: false,
      }),
      expect.objectContaining({
        version: "1.1.0",
        distinctPods: 1,
        distinctEngagements: 1,
        reused: false,
      }),
    ]);
  });
});
