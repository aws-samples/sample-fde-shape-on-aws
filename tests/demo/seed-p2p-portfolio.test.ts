import { describe, expect, test } from "vitest";

import { assertPrivateVersionedArtifactStorage } from "../../scripts/seed-p2p-portfolio.mjs";

const privateAccess = {
  BlockPublicAcls: true,
  IgnorePublicAcls: true,
  BlockPublicPolicy: true,
  RestrictPublicBuckets: true,
};

describe("artifact publication privacy gate", () => {
  test("accepts only enabled versioning and all four access blocks", () => {
    expect(() =>
      assertPrivateVersionedArtifactStorage({
        versioningStatus: "Enabled",
        publicAccessBlock: privateAccess,
      }),
    ).not.toThrow();
  });

  test.each(["Suspended", undefined])(
    "rejects unversioned storage: %s",
    (versioningStatus) => {
      expect(() =>
        assertPrivateVersionedArtifactStorage({
          versioningStatus,
          publicAccessBlock: privateAccess,
        }),
      ).toThrow("before upload");
    },
  );

  test.each(Object.keys(privateAccess))(
    "rejects a missing or disabled public-access block: %s",
    (key) => {
      for (const value of [false, undefined, "true"]) {
        expect(() =>
          assertPrivateVersionedArtifactStorage({
            versioningStatus: "Enabled",
            publicAccessBlock: { ...privateAccess, [key]: value },
          }),
        ).toThrow("before upload");
      }
    },
  );

  test("rejects an unavailable access-block configuration", () => {
    expect(() =>
      assertPrivateVersionedArtifactStorage({ versioningStatus: "Enabled" }),
    ).toThrow("before upload");
  });
});
