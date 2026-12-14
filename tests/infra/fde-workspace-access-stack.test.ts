import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { beforeAll, describe, expect, it } from "vitest";

import { FdeWorkspaceAccessStack } from "../../infra/customer-fixture/dist/index.js";

describe("customer FDE workspace access", () => {
  let template: Template;

  // Use the same bounded synthesis setup as the other infrastructure fixtures.
  beforeAll(() => {
    const app = new App();
    template = Template.fromStack(
      new FdeWorkspaceAccessStack(app, "CustomerFdeWorkspaceAccessTest"),
    );
  }, 15_000);

  it("separates Registry consumer permissions from partner artifact assumption", () => {
    template.resourceCountIs("AWS::IAM::Role", 1);
    template.hasResourceProperties("AWS::IAM::Role", {
      RoleName: { Ref: "WorkspaceRoleName" },
    });
    const rendered = JSON.stringify(template.toJSON());
    expect(rendered).toContain("agent-registry:InvokeRegistryMcp");
    expect(rendered).toContain(
      "agent-registry:SearchDiscoverableRegistryRecords",
    );
    expect(rendered).toContain(
      "agent-registry:ListDiscoverableRegistryRecords",
    );
    expect(rendered).toContain("agent-registry:GetDiscoverableRegistryRecord");
    expect(rendered).not.toContain("agent-registry:CreateRegistryRecord");
    expect(rendered).not.toContain("agent-registry:UpdateRegistryRecord");
    expect(rendered).not.toContain(
      "agent-registry:SubmitRegistryRecordForApproval",
    );
    expect(rendered).not.toContain("agent-registry:UpdateRegistryRecordStatus");
    expect(rendered).toContain("PartnerArtifactReaderRoleName");
    expect(rendered).toContain("sts:ExternalId");
    expect(rendered).not.toContain("s3:GetObject");
    expect(rendered).not.toContain("kms:Decrypt");
    expect(rendered).toContain("PartnerRegistryId");
    expect(rendered).toContain("/record/*");
    const policies = template.findResources("AWS::IAM::Policy");
    for (const resource of Object.values(policies)) {
      for (const statement of resource.Properties.PolicyDocument.Statement) {
        expect(statement.Resource).not.toBe("*");
        expect(statement.Resource).not.toEqual(["*"]);
      }
    }
    expect(rendered).not.toContain("agent-registry:GetRegistry");
    expect(rendered).not.toContain("agent-registry:ListTagsForResource");
  });
});
