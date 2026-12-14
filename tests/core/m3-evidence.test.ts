import { describe, expect, it } from "vitest";

import {
  aggregatePortfolioEvidence,
  createPartnerEvent,
  sha256Bytes,
  type PartnerLifecycleEvent,
} from "../../packages/core/dist/index.js";

function event(
  input: Omit<PartnerLifecycleEvent, "eventId" | "schemaVersion">,
): PartnerLifecycleEvent {
  return createPartnerEvent(input);
}

describe("M3 portfolio evidence", () => {
  it("aggregates by stable asset ID while preserving exact version facts", () => {
    const events = [
      event({
        eventType: "SHAPE.AssetActivated",
        occurredAt: "2026-09-21T18:00:00Z",
        assetRef: "domain-pack.invoice-domain@1.0.0",
        podAlias: "pod-alpha",
        engagementRef: "eng-aaaaaaaa",
        source: "SHAPE_CLI",
        activationMode: "EXTEND",
      }),
      event({
        eventType: "SHAPE.AssetActivated",
        occurredAt: "2026-09-21T19:00:00Z",
        assetRef: "domain-pack.invoice-domain@1.0.0",
        podAlias: "pod-beta",
        engagementRef: "eng-bbbbbbbb",
        source: "SHAPE_MCP",
        activationMode: "ADAPT",
      }),
      event({
        eventType: "SHAPE.AssetProven",
        occurredAt: "2026-09-21T20:00:00Z",
        assetRef: "domain-pack.invoice-domain@1.0.0",
        podAlias: "pod-alpha",
        engagementRef: "eng-aaaaaaaa",
        source: "SHAPE_CLI",
        proofResult: "PROVEN",
        attestationRef: sha256Bytes("sanitized-attestation"),
      }),
      event({
        eventType: "SHAPE.AssetActivated",
        occurredAt: "2026-09-21T21:00:00Z",
        assetRef: "domain-pack.invoice-domain@1.1.0",
        podAlias: "pod-gamma",
        engagementRef: "eng-cccccccc",
        source: "SHAPE_CLI",
        activationMode: "EXTEND",
      }),
    ];

    const summary = aggregatePortfolioEvidence(events);
    expect(summary.assets).toHaveLength(1);
    expect(summary.assets[0]).toMatchObject({
      assetId: "domain-pack.invoice-domain",
      lifecycle: { activated: 3 },
      proof: { proven: 1, notProven: 0, ineligible: 0 },
      distinctPods: 3,
      distinctEngagements: 3,
      reused: true,
    });
    expect(summary.assets[0]!.versions).toEqual([
      expect.objectContaining({
        version: "1.0.0",
        lifecycle: expect.objectContaining({ activated: 2 }),
        proof: { proven: 1, notProven: 0, ineligible: 0 },
        reused: true,
      }),
      expect.objectContaining({
        version: "1.1.0",
        lifecycle: expect.objectContaining({ activated: 1 }),
        proof: { proven: 0, notProven: 0, ineligible: 0 },
        reused: false,
      }),
    ]);

    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain("pod-alpha");
    expect(serialized).not.toContain("eng-aaaaaaaa");
  });

  it("derives reuse only from distinct activation facts", () => {
    const events = [
      event({
        eventType: "SHAPE.AssetActivated",
        occurredAt: "2026-09-21T18:00:00Z",
        assetRef: "domain-pack.invoice-domain@1.0.0",
        podAlias: "pod-alpha",
        engagementRef: "eng-aaaaaaaa",
        source: "SHAPE_CLI",
        activationMode: "EXTEND",
      }),
      event({
        eventType: "SHAPE.AssetFetched",
        occurredAt: "2026-09-21T18:05:00Z",
        assetRef: "domain-pack.invoice-domain@1.0.0",
        podAlias: "pod-beta",
        engagementRef: "eng-bbbbbbbb",
        source: "SHAPE_MCP",
      }),
      event({
        eventType: "SHAPE.AssetProven",
        occurredAt: "2026-09-21T18:10:00Z",
        assetRef: "domain-pack.invoice-domain@1.0.0",
        podAlias: "pod-gamma",
        engagementRef: "eng-cccccccc",
        source: "SHAPE_CLI",
        proofResult: "PROVEN",
        attestationRef: sha256Bytes("sanitized-attestation"),
      }),
    ];

    expect(aggregatePortfolioEvidence(events).assets[0]).toMatchObject({
      lifecycle: { retrieved: 1, activated: 1 },
      distinctPods: 1,
      distinctEngagements: 1,
      reused: false,
    });
  });

  it("rejects customer identifiers before aggregation", () => {
    const unsafe = {
      ...event({
        eventType: "SHAPE.AssetActivated",
        occurredAt: "2026-09-21T18:00:00Z",
        assetRef: "domain-pack.invoice-domain@1.0.0",
        podAlias: "pod-alpha",
        engagementRef: "eng-aaaaaaaa",
        source: "SHAPE_CLI",
        activationMode: "EXTEND",
      }),
      podAlias: "0".repeat(12),
    };

    expect(() => aggregatePortfolioEvidence([unsafe])).toThrow(
      /E_ACCOUNT_IDENTIFIER/,
    );
  });
});
