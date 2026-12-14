import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { beforeAll, describe, expect, it } from "vitest";
import { PartnerPortfolioStack } from "../../infra/partner/src/index.js";

let template: Template;

// All checks inspect the same immutable template; synthesize it once with a bounded setup budget.
beforeAll(() => {
  const app = new App();
  template = Template.fromStack(
    new PartnerPortfolioStack(app, "PartnerPortfolioTest"),
  );
}, 15_000);

function synthesize(): Template {
  return template;
}

describe("partner portfolio infrastructure", () => {
  it("uses the stable Agent Registry L1 with IAM and manual approval", () => {
    const template = synthesize();

    template.resourceCountIs("AWS::AgentRegistry::Registry", 1);
    template.hasResourceProperties("AWS::AgentRegistry::Registry", {
      AuthorizerType: "AWS_IAM",
      ApprovalConfiguration: {
        AutoApprovalRules: [],
      },
      Name: { Ref: "RegistryName" },
    });
  });

  it("creates encrypted versioned private stores with artifact access logs", () => {
    const template = synthesize();

    template.hasResourceProperties("AWS::S3::Bucket", {
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [
          {
            BucketKeyEnabled: true,
            ServerSideEncryptionByDefault: {
              KMSMasterKeyID: Match.anyValue(),
              SSEAlgorithm: "aws:kms",
            },
          },
        ],
      },
      LoggingConfiguration: Match.objectLike({
        LogFilePrefix: "artifact-store/",
      }),
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      VersioningConfiguration: {
        Status: "Enabled",
      },
    });

    template.hasResourceProperties("AWS::S3::BucketPolicy", {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: "s3:*",
            Condition: {
              Bool: {
                "aws:SecureTransport": "false",
              },
            },
            Effect: "Deny",
          }),
        ]),
      },
    });
  });

  it("keeps consumer, publisher, and curator authorities separate", () => {
    const rendered = JSON.stringify(synthesize().toJSON());

    expect(rendered).toContain("ConsumerRole");
    expect(rendered).toContain("PublisherRole");
    expect(rendered).toContain("CuratorRole");
    expect(rendered).toContain(
      "agent-registry:SearchDiscoverableRegistryRecords",
    );
    expect(rendered).toContain("agent-registry:GetDiscoverableRegistryRecord");
    expect(rendered).not.toContain(
      "agent-registry:BatchGetDiscoverableRegistryRecord",
    );
    expect(rendered).toContain(
      "agent-registry:SubmitRegistryRecordForApproval",
    );
    expect(rendered).toContain("agent-registry:UpdateRegistryRecordStatus");

    const resources = synthesize().findResources("AWS::IAM::Policy");
    const policies = Object.entries(resources);
    const publisherPolicy = policies.find(([logicalId]) =>
      logicalId.includes("PublisherRole"),
    );
    const consumerPolicy = policies.find(([logicalId]) =>
      logicalId.includes("ConsumerRole"),
    );
    const artifactReaderPolicy = policies.find(([logicalId]) =>
      logicalId.includes("PortfolioArtifactReaderRole"),
    );
    const curatorPolicy = policies.find(([logicalId]) =>
      logicalId.includes("CuratorRole"),
    );

    expect(JSON.stringify(publisherPolicy)).not.toContain(
      "agent-registry:UpdateRegistryRecordStatus",
    );
    expect(JSON.stringify(consumerPolicy)).not.toMatch(
      /CreateRegistryRecord|UpdateRegistryRecord|DeleteRegistryRecord/,
    );

    function hasRecordScopedAction(
      policy: (typeof policies)[number] | undefined,
      action: string,
    ): boolean {
      const statements = (policy?.[1].Properties.PolicyDocument.Statement ??
        []) as Array<{ Action: string | string[]; Resource: unknown }>;
      return statements.some((statement) => {
        const actions = Array.isArray(statement.Action)
          ? statement.Action
          : [statement.Action];
        return (
          actions.includes(action) &&
          JSON.stringify(statement.Resource).includes("/record/*")
        );
      });
    }

    expect(
      hasRecordScopedAction(
        publisherPolicy,
        "agent-registry:CreateRegistryRecord",
      ),
    ).toBe(true);
    expect(
      hasRecordScopedAction(
        publisherPolicy,
        "agent-registry:ListTagsForResource",
      ),
    ).toBe(true);
    expect(
      hasRecordScopedAction(
        consumerPolicy,
        "agent-registry:ListTagsForResource",
      ),
    ).toBe(true);
    expect(JSON.stringify(consumerPolicy)).not.toContain("s3:");
    expect(JSON.stringify(consumerPolicy)).not.toContain("kms:");
    expect(JSON.stringify(artifactReaderPolicy)).toContain(
      "s3:GetObjectVersion",
    );
    expect(JSON.stringify(artifactReaderPolicy)).toContain("kms:Decrypt");
    expect(JSON.stringify(artifactReaderPolicy)).not.toContain(
      "agent-registry:",
    );
    expect(
      hasRecordScopedAction(publisherPolicy, "agent-registry:TagResource"),
    ).toBe(true);
    expect(
      hasRecordScopedAction(
        curatorPolicy,
        "agent-registry:ListTagsForResource",
      ),
    ).toBe(true);
  });

  it("records Agent Registry management and scoped data events", () => {
    const template = synthesize();

    template.hasResourceProperties("AWS::CloudTrail::Trail", {
      EnableLogFileValidation: true,
      IsLogging: true,
      IsMultiRegionTrail: true,
      AdvancedEventSelectors: Match.arrayWith([
        Match.objectLike({
          FieldSelectors: Match.arrayWith([
            {
              Field: "eventCategory",
              Equals: ["Management"],
            },
          ]),
        }),
        Match.objectLike({
          FieldSelectors: Match.arrayWith([
            {
              Field: "eventCategory",
              Equals: ["Data"],
            },
            {
              Field: "resources.type",
              Equals: ["AWS::AgentRegistry::Registry"],
            },
            Match.objectLike({
              Field: "resources.ARN",
              Equals: [Match.anyValue()],
            }),
          ]),
        }),
      ]),
    });
  });

  it("provides minimal durable evidence and a read-only aggregate query path", () => {
    const template = synthesize();

    template.resourceCountIs("AWS::Glue::Database", 1);
    template.hasResourceProperties("AWS::Glue::Table", {
      TableInput: Match.objectLike({
        Name: "shape_lifecycle_events",
        TableType: "EXTERNAL_TABLE",
      }),
    });
    template.hasResourceProperties("AWS::Athena::WorkGroup", {
      WorkGroupConfiguration: Match.objectLike({
        EnforceWorkGroupConfiguration: true,
        BytesScannedCutoffPerQuery: 1073741824,
      }),
    });
    template.hasResourceProperties("AWS::Athena::NamedQuery", {
      QueryString: Match.stringLikeRegexp(
        "activated_count[\\s\\S]*proven_count[\\s\\S]*PARTITION BY eventid",
      ),
    });
    template.hasResourceProperties("AWS::S3::BucketPolicy", {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Sid: "RequireAppendOnlyConditionalEvidenceWrites",
            Effect: "Deny",
            Action: "s3:PutObject",
            Condition: {
              StringNotEquals: {
                "s3:if-none-match": "*",
              },
            },
          }),
          Match.objectLike({
            Sid: "DenyEvidenceObjectDeletion",
            Effect: "Deny",
            Principal: {
              AWS: "*",
            },
            Action: ["s3:DeleteObject", "s3:DeleteObjectVersion"],
          }),
        ]),
      },
    });

    const rendered = JSON.stringify(template.toJSON());
    expect(rendered).toContain("events/*");
    expect(rendered).toContain("attestations/*");
    expect(rendered).toContain("query-results/*");
    expect(rendered).not.toContain("glue:Create");
    expect(rendered).not.toContain("glue:Update");
    expect(rendered).not.toContain("glue:Delete");
  });

  it("makes the RAM consumer share optional and uses the managed permission", () => {
    const template = synthesize();

    template.hasCondition("CreateConsumerShare", {
      "Fn::Not": [
        {
          "Fn::Equals": [{ Ref: "ConsumerSharePrincipal" }, ""],
        },
      ],
    });
    template.hasResourceProperties("AWS::RAM::ResourceShare", {
      AllowExternalPrincipals: true,
      PermissionArns: [Match.anyValue()],
      Principals: [{ Ref: "ConsumerSharePrincipal" }],
      ResourceArns: [Match.anyValue()],
    });
    expect(JSON.stringify(template.toJSON())).toContain(
      "AWSRAMPermissionAgentRegistryForConsumer",
    );
  });

  it("separates Registry sharing from optional customer-assumed artifact access", () => {
    const template = synthesize();
    const reader = Object.entries(
      template.findResources("AWS::IAM::Role"),
    ).find(([id]) => id.includes("CustomerArtifactReaderRole"))?.[1];
    expect(JSON.stringify(reader)).toContain("CustomerArtifactPrefix");
    expect(JSON.stringify(reader)).not.toContain("artifacts/*");
    expect(template.toJSON().Parameters.CustomerArtifactPrefix.Default).toBe(
      "artifacts/p2p/",
    );

    template.hasCondition("CreateArtifactReader", {
      "Fn::And": [
        {
          "Fn::Not": [
            {
              "Fn::Equals": [{ Ref: "ArtifactReaderPrincipalArn" }, ""],
            },
          ],
        },
        {
          "Fn::Not": [
            {
              "Fn::Equals": [{ Ref: "ArtifactReaderExternalId" }, ""],
            },
          ],
        },
      ],
    });
    template.hasResourceProperties("AWS::IAM::Role", {
      AssumeRolePolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: "sts:AssumeRole",
            Condition: {
              StringEquals: {
                "sts:ExternalId": { Ref: "ArtifactReaderExternalId" },
              },
            },
            Principal: {
              AWS: { Ref: "ArtifactReaderPrincipalArn" },
            },
          }),
        ]),
      },
      Policies: Match.arrayWith([
        Match.objectLike({
          PolicyDocument: {
            Statement: Match.arrayWith([
              Match.objectLike({
                Action: "s3:GetObjectVersion",
                Effect: "Allow",
              }),
              Match.objectLike({
                Action: "kms:Decrypt",
                Effect: "Allow",
              }),
            ]),
          },
        }),
      ]),
    });

    const rendered = JSON.stringify(template.toJSON());
    const roles = template.findResources("AWS::IAM::Role");
    const artifactReader = Object.entries(roles).find(([logicalId]) =>
      logicalId.includes("CustomerArtifactReaderRole"),
    );
    const renderedArtifactReader = JSON.stringify(artifactReader);
    const ram = rendered.indexOf("ConsumerSharePrincipal");
    const artifactTrust = rendered.indexOf("ArtifactReaderPrincipalArn");
    expect(ram).toBeGreaterThan(-1);
    expect(artifactTrust).toBeGreaterThan(-1);
    expect(ram).not.toBe(artifactTrust);
    expect(renderedArtifactReader).not.toContain('"s3:GetObject"');
    expect(renderedArtifactReader).not.toContain('"s3:ListBucket"');
  });

  it("does not embed concrete accounts, endpoints, or secrets", () => {
    const rendered = JSON.stringify(synthesize().toJSON());

    expect(rendered).not.toMatch(/\b[0-9]{12}\b/);
    expect(rendered).not.toMatch(/https?:\/\//);
    expect(rendered.toLowerCase()).not.toMatch(
      /access[_-]?key|secret[_-]?key|password|bearer\s/,
    );
  });

  it("exposes only deployment identifiers needed by repeatable validation", () => {
    const outputs = synthesize().toJSON().Outputs;

    expect(Object.keys(outputs)).toEqual(
      expect.arrayContaining([
        "RegistryId",
        "RegistryArn",
        "ArtifactBucketName",
        "EvidenceBucketName",
        "ConsumerRoleArn",
        "PortfolioArtifactReaderRoleArn",
        "CustomerArtifactReaderRoleArn",
        "PublisherRoleArn",
        "CuratorRoleArn",
        "EvidenceWriterRoleArn",
        "PortfolioQueryRoleArn",
        "PortfolioQueryWorkGroupName",
      ]),
    );
    expect(JSON.stringify(outputs)).not.toMatch(
      /access[_-]?key|secret[_-]?key|password|bearer\s/i,
    );
  });
});
