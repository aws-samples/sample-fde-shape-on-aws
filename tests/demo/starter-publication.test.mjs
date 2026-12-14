import { describe, expect, it, vi } from "vitest";
import { seedAsset } from "../../scripts/seed-p2p-portfolio.mjs";

function pendingFixture() {
  const prepared = {
    assetRef: "skill.synthetic@1.0.0",
    digest: `sha256:${"a".repeat(64)}`,
    template: { kind: "SKILL", name: "synthetic", version: "1.0.0" },
  };
  const existing = {
    name: "shape.skill.synthetic",
    recordVersion: "1.0.0",
    recordArn: "synthetic-record-arn",
    recordId: "synthetic-record-id",
    status: "PENDING_APPROVAL",
  };
  const publisherClient = {
    send: vi.fn(async (command) => {
      switch (command.constructor.name) {
        case "ListRegistryRecordsCommand":
          return { registryRecords: [existing] };
        case "ListTagsForResourceCommand":
          return {
            tags: {
              "shape:artifact-sha256": prepared.digest,
              "shape:artifact-bucket": "synthetic-bucket",
              "shape:artifact-key":
                "artifacts/p2p/skill/synthetic/1.0.0/bundle.json",
            },
          };
        case "GetRegistryRecordCommand":
          return existing;
        default:
          throw new Error("Unexpected publication or approval mutation.");
      }
    }),
  };
  return {
    prepared,
    publisherClient,
    registryId: "synthetic-registry",
    bucket: "synthetic-bucket",
    artifactPrefix: "artifacts/p2p/",
    s3: { send: vi.fn() },
    approve: false,
  };
}

describe("starter publication keeps curator authority optional", () => {
  it("leaves pending records pending without a curator or automatic approval", async () => {
    const fixture = pendingFixture();
    await expect(seedAsset(fixture)).resolves.toEqual({
      assetRef: fixture.prepared.assetRef,
      status: "PENDING_APPROVAL",
    });
    expect(fixture.s3.send).not.toHaveBeenCalled();
  });

  it("requires explicit curator authority before any starter approval calls", async () => {
    const fixture = pendingFixture();
    await expect(seedAsset({ ...fixture, approve: true })).rejects.toThrow(
      "explicit curator authority",
    );
    expect(fixture.publisherClient.send).not.toHaveBeenCalled();
    expect(fixture.s3.send).not.toHaveBeenCalled();
  });
});
