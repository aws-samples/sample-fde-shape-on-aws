import { CfnOutput, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { Role, ServicePrincipal } from "aws-cdk-lib/aws-iam";
import {
  BlockPublicAccess,
  Bucket,
  BucketEncryption,
} from "aws-cdk-lib/aws-s3";
import {
  Peer,
  Port,
  SecurityGroup,
  SubnetType,
  Vpc,
  type IVpc,
} from "aws-cdk-lib/aws-ec2";
import type { Construct } from "constructs";

/**
 * A deliberately existing customer foundation. SHAPE must observe and extend
 * these resources; the reference blueprint must not create replacements.
 */
export class CustomerFoundationStack extends Stack {
  public constructor(scope: Construct, id: string, props: StackProps = {}) {
    super(scope, id, props);

    const vpc = new Vpc(this, "DeliveryVpc", {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        {
          name: "private-runtime",
          subnetType: SubnetType.PRIVATE_ISOLATED,
        },
      ],
    });

    const runtimeSecurityGroup = new SecurityGroup(
      this,
      "RuntimeSecurityGroup",
      {
        // CDK 2.270's Vpc/IVpc declarations conflict under TS 7 exact optionals.
        vpc: vpc as unknown as IVpc,
        allowAllOutbound: false,
        description: "Customer-owned network boundary for agent workloads.",
      },
    );
    runtimeSecurityGroup.addEgressRule(
      Peer.ipv4(vpc.vpcCidrBlock),
      Port.tcp(443),
      "Allow private HTTPS integrations inside the customer VPC.",
    );

    new Role(this, "RuntimeRole", {
      assumedBy: new ServicePrincipal("bedrock-agentcore.amazonaws.com", {
        conditions: {
          StringEquals: {
            "aws:SourceAccount": this.account,
          },
          ArnLike: {
            "aws:SourceArn": `arn:${this.partition}:bedrock-agentcore:${this.region}:${this.account}:runtime/*`,
          },
        },
      }),
      description:
        "Customer-owned workload identity retained across FDE engagements.",
    });

    new LogGroup(this, "RuntimeLogGroup", {
      retention: RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const deliveryArtifactBucket = new Bucket(this, "DeliveryArtifactBucket", {
      encryption: BucketEncryption.S3_MANAGED,
      versioned: true,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    new CfnOutput(this, "DeliveryArtifactBucketName", {
      value: deliveryArtifactBucket.bucketName,
      description:
        "Customer-owned store for immutable deployment inputs such as Harness skills.",
    });
  }
}
