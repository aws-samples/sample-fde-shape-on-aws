import { CfnOutput, CfnParameter, Stack, type StackProps } from "aws-cdk-lib";
import {
  AccountRootPrincipal,
  Effect,
  PolicyStatement,
  Role,
} from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";

export interface FdeWorkspaceAccessStackProps extends StackProps {
  readonly operatorPrincipalId?: string;
}

export class FdeWorkspaceAccessStack extends Stack {
  public constructor(
    scope: Construct,
    id: string,
    props: FdeWorkspaceAccessStackProps = {},
  ) {
    super(scope, id, props);

    const partnerAccountId = new CfnParameter(this, "PartnerAccountId", {
      type: "String",
      description:
        "Partner AWS account that owns the shared Registry and artifact-reader role.",
      allowedPattern: "^\\d{12}$",
    });
    const partnerRegistryId = new CfnParameter(this, "PartnerRegistryId", {
      type: "String",
      minLength: 1,
      maxLength: 100,
      allowedPattern: "^[A-Za-z0-9_-]+$",
      description:
        "Exact partner Registry ID approved by the customer; search grants cover all approved records in this registry.",
    });
    const workspaceRoleName = new CfnParameter(this, "WorkspaceRoleName", {
      type: "String",
      default: "shape-fde-workspace-reader",
      allowedPattern: "^[A-Za-z0-9+=,.@_-]{1,64}$",
      description:
        "Customer-owned workspace role name; use a new name for an isolated validation.",
    });
    const artifactReaderExternalId = new CfnParameter(
      this,
      "ArtifactReaderExternalId",
      {
        type: "String",
        noEcho: true,
        minLength: 16,
        description:
          "External ID agreed with the partner for exact artifact retrieval.",
      },
    );
    const partnerArtifactReaderRoleName = new CfnParameter(
      this,
      "PartnerArtifactReaderRoleName",
      {
        type: "String",
        default: "shape-partner-artifact-reader",
        allowedPattern: "^[A-Za-z0-9+=,.@_-]{1,64}$",
        description:
          "Exact partner artifact-reader role name authorized for this workspace.",
      },
    );

    const role = new Role(this, "FdeWorkspaceRole", {
      assumedBy: props.operatorPrincipalId
        ? new AccountRootPrincipal().withConditions({
            StringLike: { "aws:userid": props.operatorPrincipalId },
          })
        : new AccountRootPrincipal(),
      roleName: workspaceRoleName.valueAsString,
      description:
        "Customer-local FDE identity for shared Registry discovery and separately authorized artifact retrieval.",
    });
    const registryArn = `arn:${this.partition}:agent-registry:${this.region}:${partnerAccountId.valueAsString}:registry/${partnerRegistryId.valueAsString}`;
    role.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [
          "agent-registry:InvokeRegistryMcp",
          "agent-registry:ListDiscoverableRegistryRecords",
          "agent-registry:SearchDiscoverableRegistryRecords",
        ],
        resources: [registryArn],
      }),
    );
    role.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ["agent-registry:GetDiscoverableRegistryRecord"],
        resources: [`${registryArn}/record/*`],
      }),
    );
    role.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ["sts:AssumeRole"],
        resources: [
          `arn:${this.partition}:iam::${partnerAccountId.valueAsString}:role/${partnerArtifactReaderRoleName.valueAsString}`,
        ],
        conditions: {
          StringEquals: {
            "sts:ExternalId": artifactReaderExternalId.valueAsString,
          },
        },
      }),
    );

    new CfnOutput(this, "FdeWorkspaceRoleArn", {
      value: role.roleArn,
      description:
        "Customer-side role used by the coding-agent workspace for SHAPE discovery and artifact-reader assumption.",
    });
  }
}
