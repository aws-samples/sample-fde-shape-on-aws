import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { beforeAll, describe, expect, it } from "vitest";

import { PartnerPortfolioStack } from "../../infra/partner/src/index.js";

let template: Template;

// Synthesis is integration setup, not a per-assertion performance requirement.
beforeAll(() => {
  const app = new App();
  template = Template.fromStack(
    new PartnerPortfolioStack(app, "M7ReviewPortfolio"),
  );
}, 15_000);

function resources(type: string): Record<string, Record<string, unknown>> {
  return template.findResources(type) as Record<
    string,
    Record<string, unknown>
  >;
}

describe("M7 IAM and evidence review", () => {
  it("separates partner Registry discovery from exact artifact access", () => {
    const policies = resources("AWS::IAM::Policy");
    const consumer = Object.entries(policies).find(([logicalId]) =>
      logicalId.includes("ConsumerRole"),
    );
    const reader = Object.entries(policies).find(([logicalId]) =>
      logicalId.includes("PortfolioArtifactReaderRole"),
    );
    const renderedConsumer = JSON.stringify(consumer);
    const renderedReader = JSON.stringify(reader);

    expect(renderedConsumer).toContain(
      "agent-registry:GetDiscoverableRegistryRecord",
    );
    expect(renderedConsumer).not.toContain("s3:");
    expect(renderedConsumer).not.toContain("kms:");
    expect(renderedReader).toContain("s3:GetObjectVersion");
    expect(renderedReader).toContain("kms:Decrypt");
    expect(renderedReader).not.toContain("agent-registry:");
    expect(renderedReader).not.toContain('"s3:GetObject"');
    expect(renderedReader).not.toContain("s3:ListBucket");
    expect(renderedReader).not.toContain("s3:PutObject");
  });

  it("limits the customer-assumed reader to versioned artifacts and KMS decrypt", () => {
    const roles = resources("AWS::IAM::Role");
    const reader = Object.entries(roles).find(([logicalId]) =>
      logicalId.includes("CustomerArtifactReaderRole"),
    );
    const rendered = JSON.stringify(reader);

    expect(rendered).toContain("sts:ExternalId");
    expect(rendered).toContain("s3:GetObjectVersion");
    expect(rendered).toContain("kms:Decrypt");
    expect(rendered).not.toContain('"s3:GetObject"');
    expect(rendered).not.toContain("s3:ListBucket");
    expect(rendered).not.toContain("agent-registry:");
  });

  it("limits the evidence writer to append and collision verification", () => {
    const policies = resources("AWS::IAM::Policy");
    const writer = Object.entries(policies).find(([logicalId]) =>
      logicalId.includes("EvidenceWriterRole"),
    );
    const rendered = JSON.stringify(writer);

    expect(rendered).toContain("s3:PutObject");
    expect(rendered).toContain("s3:GetObject");
    expect(rendered).toContain("kms:Decrypt");
    expect(rendered).toContain("events/*");
    expect(rendered).toContain("attestations/*");
    expect(rendered).not.toContain("s3:ListBucket");
    expect(rendered).not.toContain("s3:DeleteObject");
  });

  it("retains versioning on the evidence store", () => {
    const buckets = resources("AWS::S3::Bucket");
    const evidence = Object.entries(buckets).find(([logicalId]) =>
      logicalId.includes("EvidenceBucket"),
    );

    expect(evidence?.[1]).toMatchObject({
      Properties: {
        VersioningConfiguration: { Status: "Enabled" },
      },
    });
  });
});
