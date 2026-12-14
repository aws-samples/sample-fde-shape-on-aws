import { describe, expect, test } from "vitest";

import {
  createBuilderAccessEvidence,
  formatBuilderAccessEvidence,
} from "../../scripts/verify-builder-access.mjs";

const input = {
  checkedAt: "2026-09-28T20:00:00Z",
  ramResourceAssociated: true,
  ramPrincipalAssociated: true,
  ramConsumerPermissionAttached: true,
  candidateRefs: [
    "shape.skill.invoice-exception-triage@1.0.0",
    "shape.mcp.sap-odata-p2p@1.0.0",
  ],
  directArtifactAccessDenied: true,
  artifactReaderRoleAssumed: true,
};

describe("builder access proof", () => {
  test("retains only sanitized boundary evidence", () => {
    const evidence = createBuilderAccessEvidence(input);

    expect(evidence).toMatchObject({
      schemaVersion: "shape.builder-access-proof.v2",
      registryAuthorization: "AWS_RAM_CONSUMER",
      incomingRegistryShareVisible: true,
      ramResourceAssociation: "ASSOCIATED",
      ramPrincipalAssociation: "ASSOCIATED",
      ramManagedPermission: "AWSRAMPermissionAgentRegistryForConsumer",
      directArtifactAccess: "DENIED",
      artifactAuthorization: "EXTERNAL_ID_ASSUMED_ROLE",
      artifactReaderRoleAssumption: "VERIFIED",
      artifactBytesReadDuringAccessProof: false,
      exactArtifactVerificationDeferredUntilSelectionApproval: true,
      partnerAccessToCustomerGranted: false,
      rawRegistryResponseStored: false,
      artifactBytesStored: false,
      customerIdentifiersIncluded: false,
      liveResourceCoordinatesIncluded: false,
    });
    expect(formatBuilderAccessEvidence(evidence)).toContain("RESULT READY");
    expect(JSON.stringify(evidence)).not.toMatch(
      /accountId|registryArn|bucket|roleArn|externalId|endpoint/i,
    );
  });

  test.each([
    ["missing RAM resource", { ramResourceAssociated: false }],
    ["missing RAM principal", { ramPrincipalAssociated: false }],
    ["wrong RAM permission", { ramConsumerPermissionAttached: false }],
    ["direct artifact access allowed", { directArtifactAccessDenied: false }],
    ["reader role not assumed", { artifactReaderRoleAssumed: false }],
  ])("fails closed for %s", (_label, override) => {
    expect(() =>
      createBuilderAccessEvidence({ ...input, ...override }),
    ).toThrow(
      "The builder access path did not satisfy every authorization boundary.",
    );
  });
});
