import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { beforeAll, describe, expect, it } from "vitest";

import { CustomerFoundationStack } from "../../infra/customer-fixture/dist/index.js";

describe("existing customer foundation", () => {
  let template: Template;

  // CDK assembly is fixture setup, not part of the assertion time budget.
  // Keep it bounded independently on shared CI runners.
  beforeAll(() => {
    const app = new App();
    const stack = new CustomerFoundationStack(
      app,
      "ExistingCustomerFoundationTest",
    );
    template = Template.fromStack(stack);
  }, 15_000);

  it("contains customer-owned network, identity, and observability resources", () => {
    template.resourceCountIs("AWS::EC2::VPC", 1);
    template.resourceCountIs("AWS::EC2::SecurityGroup", 1);
    template.resourceCountIs("AWS::IAM::Role", 1);
    template.resourceCountIs("AWS::Logs::LogGroup", 1);
    template.resourceCountIs("AWS::S3::Bucket", 1);
    template.hasResourceProperties("AWS::S3::Bucket", {
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [
          {
            ServerSideEncryptionByDefault: {
              SSEAlgorithm: "AES256",
            },
          },
        ],
      },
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
    template.hasResourceProperties("AWS::IAM::Role", {
      AssumeRolePolicyDocument: {
        Statement: [
          {
            Action: "sts:AssumeRole",
            Condition: {
              ArnLike: {
                "aws:SourceArn": {
                  "Fn::Join": [
                    "",
                    [
                      "arn:",
                      { Ref: "AWS::Partition" },
                      ":bedrock-agentcore:",
                      { Ref: "AWS::Region" },
                      ":",
                      { Ref: "AWS::AccountId" },
                      ":runtime/*",
                    ],
                  ],
                },
              },
              StringEquals: {
                "aws:SourceAccount": { Ref: "AWS::AccountId" },
              },
            },
            Effect: "Allow",
            Principal: {
              Service: "bedrock-agentcore.amazonaws.com",
            },
          },
        ],
        Version: "2012-10-17",
      },
    });
    expect(template.toJSON()).not.toHaveProperty(
      "Resources.ReplacementAgentCoreFoundation",
    );
  });
});
