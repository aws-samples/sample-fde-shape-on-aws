import { describe, expect, it } from "vitest";
import {
  assertEvidenceExportApproval,
  createEvidenceExportPreview,
  createPartnerEvent,
  sha256Bytes,
  type EvidenceExportApproval,
} from "../../packages/core/dist/index.js";

const destination = {
  accountId: "111122223333",
  region: "us-west-2",
  stackName: "ShapePartnerPortfolio",
};
const event = createPartnerEvent({
  eventType: "SHAPE.AssetDiscovered",
  occurredAt: "2026-11-16T12:00:00Z",
  assetRef: "skill.document-review@1.0.0",
  podAlias: "pod-alpha",
  engagementRef: "eng-demo0001",
  source: "SHAPE_CLI",
});
const approval = (previewRef: string): EvidenceExportApproval => ({
  schemaVersion: "shape.evidence-export-approval.v1",
  previewRef,
  approvedByAlias: "curator-alpha",
  approvedAt: "2026-11-16T12:10:00Z",
  disclosureBasis: "SYNTHETIC",
});

describe("explicit permitted-learning export", () => {
  it("returns only counts, classifications and digests for review", async () => {
    const preview = await createEvidenceExportPreview({
      destination,
      events: [event],
    });
    expect(JSON.stringify(preview)).not.toContain(destination.accountId);
    expect(JSON.stringify(preview)).not.toContain(destination.stackName);
    expect(preview).toMatchObject({
      eventCount: 1,
      attestationCount: 0,
      rawEvidenceIncluded: false,
    });
    expect(() =>
      assertEvidenceExportApproval(approval(preview.previewRef), preview),
    ).not.toThrow();
  });
  it("invalidates approval when payload or logical destination changes", async () => {
    const original = await createEvidenceExportPreview({
      destination,
      events: [event],
    });
    const changed = [
      await createEvidenceExportPreview({
        destination: { ...destination, region: "us-east-1" },
        events: [event],
      }),
      await createEvidenceExportPreview({
        destination,
        events: [
          createPartnerEvent({
            eventType: "SHAPE.AssetDiscovered",
            occurredAt: "2026-11-16T12:01:00Z",
            assetRef: event.assetRef,
            podAlias: event.podAlias,
            engagementRef: event.engagementRef,
            source: event.source,
          }),
        ],
      }),
    ];
    for (const preview of changed) {
      expect(() =>
        assertEvidenceExportApproval(approval(original.previewRef), preview),
      ).toThrow(/explicit disclosure approval/);
    }
  });
  it("requires a permission reference for customer-derived learning", async () => {
    const preview = await createEvidenceExportPreview({
      destination,
      events: [event],
    });
    const customerApproval = {
      ...approval(preview.previewRef),
      disclosureBasis: "CUSTOMER_PERMISSION" as const,
    };
    expect(() =>
      assertEvidenceExportApproval(customerApproval, preview),
    ).toThrow(/permission reference/);
    expect(() =>
      assertEvidenceExportApproval(
        {
          ...customerApproval,
          permissionRef: sha256Bytes("customer-local-reviewed-permission"),
        },
        preview,
      ),
    ).not.toThrow();
  });
  it("rejects unknown approval fields and duplicate events", async () => {
    const preview = await createEvidenceExportPreview({
      destination,
      events: [event],
    });
    expect(() =>
      assertEvidenceExportApproval(
        {
          ...approval(preview.previewRef),
          customerContent: "not permitted",
        } as EvidenceExportApproval,
        preview,
      ),
    ).toThrow(/explicit disclosure approval/);
    await expect(
      createEvidenceExportPreview({ destination, events: [event, event] }),
    ).rejects.toThrow(/Duplicate/);
  });
  it("rejects raw or malformed attestations before preview approval", async () => {
    await expect(
      createEvidenceExportPreview({
        destination,
        events: [event],
        attestation: {
          schemaVersion: "shape.proof-attestation.v1",
          rawEvidence: "private",
        } as never,
      }),
    ).rejects.toThrow(/validation failed/);
  });
});
