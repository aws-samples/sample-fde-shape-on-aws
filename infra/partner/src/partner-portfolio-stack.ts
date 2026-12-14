import {
  Aws,
  CfnCondition,
  CfnOutput,
  CfnParameter,
  Fn,
  Names,
  RemovalPolicy,
  Stack,
  type StackProps,
} from "aws-cdk-lib";
import { CfnRegistry } from "aws-cdk-lib/aws-agentregistry";
import { CfnNamedQuery, CfnWorkGroup } from "aws-cdk-lib/aws-athena";
import { CfnTrail } from "aws-cdk-lib/aws-cloudtrail";
import { CfnDatabase, CfnTable } from "aws-cdk-lib/aws-glue";
import {
  AccountRootPrincipal,
  AnyPrincipal,
  CfnRole,
  Effect,
  PolicyStatement,
  Role,
  ServicePrincipal,
} from "aws-cdk-lib/aws-iam";
import { Key } from "aws-cdk-lib/aws-kms";
import { CfnResourceShare } from "aws-cdk-lib/aws-ram";
import {
  BlockPublicAccess,
  Bucket,
  BucketEncryption,
  type IBucket,
} from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";

export interface PartnerPortfolioStackProps extends StackProps {
  readonly registryNameDefault?: string;
  /** Guided setup restricts workforce trusts to the authenticated IAM principal ID. */
  readonly operatorPrincipalId?: string;
  readonly roleNamePrefix?: string;
}

const ARTIFACT_PREFIX = "artifacts/*";
const EVENT_PREFIX = "events/*";
const ATTESTATION_PREFIX = "attestations/*";
const QUERY_RESULTS_PREFIX = "query-results/*";

const registryDiscoveryActions = [
  "agent-registry:InvokeRegistryMcp",
  "agent-registry:ListDiscoverableRegistryRecords",
  "agent-registry:SearchDiscoverableRegistryRecords",
];
const recordDiscoveryActions = ["agent-registry:GetDiscoverableRegistryRecord"];

export class PartnerPortfolioStack extends Stack {
  public constructor(
    scope: Construct,
    id: string,
    props: PartnerPortfolioStackProps = {},
  ) {
    super(scope, id, props);

    const registryName = new CfnParameter(this, "RegistryName", {
      type: "String",
      default: props.registryNameDefault ?? "shape-partner-portfolio",
      description: "Name for the partner-owned AWS Agent Registry.",
      minLength: 1,
      maxLength: 100,
    });
    const consumerSharePrincipal = new CfnParameter(
      this,
      "ConsumerSharePrincipal",
      {
        type: "String",
        default: "",
        description:
          "Optional AWS RAM principal. Leave empty to omit the consumer share.",
      },
    );
    const createConsumerShare = new CfnCondition(this, "CreateConsumerShare", {
      expression: Fn.conditionNot(
        Fn.conditionEquals(consumerSharePrincipal.valueAsString, ""),
      ),
    });
    const artifactReaderPrincipalArn = new CfnParameter(
      this,
      "ArtifactReaderPrincipalArn",
      {
        type: "String",
        default: "",
        description:
          "Optional customer-owned IAM role ARN trusted to assume the narrow artifact-reader role.",
      },
    );
    const artifactReaderExternalId = new CfnParameter(
      this,
      "ArtifactReaderExternalId",
      {
        type: "String",
        default: "",
        noEcho: true,
        description:
          "External ID agreed with the customer for the optional artifact-reader trust.",
      },
    );
    const artifactReaderRoleName = new CfnParameter(
      this,
      "ArtifactReaderRoleName",
      {
        type: "String",
        default: "shape-partner-artifact-reader",
        allowedPattern: "^[A-Za-z0-9+=,.@_-]{1,64}$",
        description:
          "Name for the optional customer-assumed exact-artifact reader role.",
      },
    );
    const customerArtifactPrefix = new CfnParameter(
      this,
      "CustomerArtifactPrefix",
      {
        type: "String",
        default: "artifacts/p2p/",
        allowedPattern: "^artifacts/(?:[A-Za-z0-9][A-Za-z0-9_-]*/)+$",
        description:
          "Recipient-approved artifact prefix, ending in /. Do not put private drafts or other customers' artifacts here.",
      },
    );
    const createArtifactReader = new CfnCondition(
      this,
      "CreateArtifactReader",
      {
        expression: Fn.conditionAnd(
          Fn.conditionNot(
            Fn.conditionEquals(artifactReaderPrincipalArn.valueAsString, ""),
          ),
          Fn.conditionNot(
            Fn.conditionEquals(artifactReaderExternalId.valueAsString, ""),
          ),
        ),
      },
    );

    const dataKey = new Key(this, "PartnerDataKey", {
      description: "Encrypts SHAPE partner artifacts and lifecycle evidence.",
      enableKeyRotation: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const accessLogBucket = new Bucket(this, "AccessLogBucket", {
      encryption: BucketEncryption.S3_MANAGED,
      versioned: true,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    // CDK 2.270's Bucket/IBucket declarations conflict under TS 7 exact optionals.
    const accessLogDestination = accessLogBucket as unknown as IBucket;

    const artifactBucket = new Bucket(this, "ArtifactBucket", {
      encryption: BucketEncryption.KMS,
      encryptionKey: dataKey,
      bucketKeyEnabled: true,
      versioned: true,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      serverAccessLogsBucket: accessLogDestination,
      serverAccessLogsPrefix: "artifact-store/",
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const evidenceBucket = new Bucket(this, "EvidenceBucket", {
      encryption: BucketEncryption.KMS,
      encryptionKey: dataKey,
      bucketKeyEnabled: true,
      versioned: true,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      serverAccessLogsBucket: accessLogDestination,
      serverAccessLogsPrefix: "evidence-store/",
      removalPolicy: RemovalPolicy.RETAIN,
    });
    evidenceBucket.addToResourcePolicy(
      new PolicyStatement({
        sid: "RequireAppendOnlyConditionalEvidenceWrites",
        effect: Effect.DENY,
        principals: [new AccountRootPrincipal()],
        actions: ["s3:PutObject"],
        resources: [
          evidenceBucket.arnForObjects(EVENT_PREFIX),
          evidenceBucket.arnForObjects(ATTESTATION_PREFIX),
        ],
        conditions: {
          StringNotEquals: {
            "s3:if-none-match": "*",
          },
        },
      }),
    );
    evidenceBucket.addToResourcePolicy(
      new PolicyStatement({
        sid: "DenyEvidenceObjectDeletion",
        effect: Effect.DENY,
        principals: [new AnyPrincipal()],
        actions: ["s3:DeleteObject", "s3:DeleteObjectVersion"],
        resources: [
          evidenceBucket.arnForObjects(EVENT_PREFIX),
          evidenceBucket.arnForObjects(ATTESTATION_PREFIX),
        ],
      }),
    );

    const trailBucket = new Bucket(this, "TrailBucket", {
      encryption: BucketEncryption.S3_MANAGED,
      versioned: true,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      serverAccessLogsBucket: accessLogDestination,
      serverAccessLogsPrefix: "cloudtrail-store/",
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const registry = new CfnRegistry(this, "Registry", {
      name: registryName.valueAsString,
      description: "Partner-owned governed portfolio of reusable SHAPE assets.",
      authorizerType: "AWS_IAM",
      approvalConfiguration: {
        autoApprovalRules: [],
      },
      tags: [
        { key: "Project", value: "SHAPE" },
        { key: "Boundary", value: "Partner" },
      ],
    });

    const registryArn = registry.attrRegistryArn;
    const recordArn = `${registryArn}/record/*`;
    const rolePrincipal = props.operatorPrincipalId
      ? new AccountRootPrincipal().withConditions({
          StringLike: {
            "aws:userid": props.operatorPrincipalId,
          },
        })
      : new AccountRootPrincipal();
    const roleName = (suffix: string): { roleName?: string } =>
      props.roleNamePrefix
        ? { roleName: `${props.roleNamePrefix}-${suffix}` }
        : {};

    const consumerRole = new Role(this, "ConsumerRole", {
      ...roleName("reader"),
      assumedBy: rolePrincipal,
      description: "Searches approved registry records.",
    });
    consumerRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ["agent-registry:GetRegistry", ...registryDiscoveryActions],
        resources: [registryArn],
      }),
    );
    consumerRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [
          ...recordDiscoveryActions,
          "agent-registry:ListTagsForResource",
        ],
        resources: [recordArn],
      }),
    );

    const portfolioArtifactReader = new Role(
      this,
      "PortfolioArtifactReaderRole",
      {
        ...roleName("artifact-reader"),
        assumedBy: rolePrincipal,
        description:
          "Reads exact immutable partner artifact versions independently of Registry discovery.",
      },
    );
    portfolioArtifactReader.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ["s3:GetObjectVersion"],
        resources: [artifactBucket.arnForObjects(ARTIFACT_PREFIX)],
      }),
    );
    dataKey.grantDecrypt(portfolioArtifactReader);
    const customerArtifactReader = new CfnRole(
      this,
      "CustomerArtifactReaderRole",
      {
        roleName: artifactReaderRoleName.valueAsString,
        description:
          "Optional partner-side role assumed by one approved customer role to read exact artifact versions.",
        assumeRolePolicyDocument: {
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Action: "sts:AssumeRole",
              Principal: {
                AWS: artifactReaderPrincipalArn.valueAsString,
              },
              Condition: {
                StringEquals: {
                  "sts:ExternalId": artifactReaderExternalId.valueAsString,
                },
              },
            },
          ],
        },
        policies: [
          {
            policyName: "ReadExactPartnerArtifacts",
            policyDocument: {
              Version: "2012-10-17",
              Statement: [
                {
                  Effect: "Allow",
                  Action: "s3:GetObjectVersion",
                  Resource: artifactBucket.arnForObjects(
                    `${customerArtifactPrefix.valueAsString}*`,
                  ),
                },
                {
                  Effect: "Allow",
                  Action: "kms:Decrypt",
                  Resource: dataKey.keyArn,
                  Condition: {
                    StringEquals: {
                      "kms:ViaService": `s3.${Aws.REGION}.${Aws.URL_SUFFIX}`,
                    },
                  },
                },
              ],
            },
          },
        ],
      },
    );
    customerArtifactReader.cfnOptions.condition = createArtifactReader;

    const publisherRole = new Role(this, "PublisherRole", {
      ...roleName("publisher"),
      assumedBy: rolePrincipal,
      description:
        "Publishes registry drafts and submits them for manual approval.",
    });
    publisherRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [
          "agent-registry:CreateRegistryRecord",
          "agent-registry:GetRegistry",
          "agent-registry:ListRegistryRecords",
          ...registryDiscoveryActions,
        ],
        resources: [registryArn],
      }),
    );
    publisherRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: recordDiscoveryActions,
        resources: [recordArn],
      }),
    );
    publisherRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [
          "agent-registry:CreateRegistryRecord",
          "agent-registry:GetRegistryRecord",
          "agent-registry:ListTagsForResource",
          "agent-registry:SubmitRegistryRecordForApproval",
          "agent-registry:TagResource",
          "agent-registry:UpdateRegistryRecord",
        ],
        resources: [recordArn],
      }),
    );
    artifactBucket.grantRead(publisherRole, ARTIFACT_PREFIX);
    artifactBucket.grantPut(publisherRole, ARTIFACT_PREFIX);

    const curatorRole = new Role(this, "CuratorRole", {
      ...roleName("curator"),
      assumedBy: rolePrincipal,
      description:
        "Reviews registry records and changes approval or deprecation status.",
    });
    curatorRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [
          "agent-registry:GetRegistry",
          "agent-registry:ListRegistryRecords",
        ],
        resources: [registryArn],
      }),
    );
    curatorRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [
          "agent-registry:GetRegistryRecord",
          "agent-registry:ListTagsForResource",
          "agent-registry:UpdateRegistryRecordStatus",
        ],
        resources: [recordArn],
      }),
    );
    artifactBucket.grantRead(curatorRole, ARTIFACT_PREFIX);

    const evidenceWriterRole = new Role(this, "EvidenceWriterRole", {
      assumedBy: rolePrincipal,
      description:
        "Appends contract-validated lifecycle events and proof attestations.",
    });
    evidenceBucket.grantPut(evidenceWriterRole, EVENT_PREFIX);
    evidenceBucket.grantPut(evidenceWriterRole, ATTESTATION_PREFIX);
    evidenceWriterRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ["s3:GetObject"],
        resources: [
          evidenceBucket.arnForObjects(EVENT_PREFIX),
          evidenceBucket.arnForObjects(ATTESTATION_PREFIX),
        ],
      }),
    );
    dataKey.grantDecrypt(evidenceWriterRole);

    const trailName = Names.uniqueResourceName(this, {
      maxLength: 100,
      separator: "-",
    });
    const trailArn = this.formatArn({
      service: "cloudtrail",
      resource: "trail",
      resourceName: trailName,
    });
    const cloudTrailPrincipal = new ServicePrincipal(
      "cloudtrail.amazonaws.com",
    );
    trailBucket.addToResourcePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        principals: [cloudTrailPrincipal],
        actions: ["s3:GetBucketAcl"],
        resources: [trailBucket.bucketArn],
        conditions: {
          StringEquals: {
            "aws:SourceArn": trailArn,
          },
        },
      }),
    );
    trailBucket.addToResourcePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        principals: [cloudTrailPrincipal],
        actions: ["s3:PutObject"],
        resources: [trailBucket.arnForObjects(`AWSLogs/${Aws.ACCOUNT_ID}/*`)],
        conditions: {
          StringEquals: {
            "aws:SourceArn": trailArn,
            "s3:x-amz-acl": "bucket-owner-full-control",
          },
        },
      }),
    );

    const trail = new CfnTrail(this, "RegistryTrail", {
      trailName,
      s3BucketName: trailBucket.bucketName,
      isLogging: true,
      isMultiRegionTrail: true,
      includeGlobalServiceEvents: true,
      enableLogFileValidation: true,
      advancedEventSelectors: [
        {
          name: "Management events",
          fieldSelectors: [{ field: "eventCategory", equalTo: ["Management"] }],
        },
        {
          name: "Agent Registry data events",
          fieldSelectors: [
            { field: "eventCategory", equalTo: ["Data"] },
            {
              field: "resources.type",
              equalTo: ["AWS::AgentRegistry::Registry"],
            },
            { field: "resources.ARN", equalTo: [registryArn] },
          ],
        },
      ],
    });
    if (trailBucket.policy !== undefined) {
      trail.node.addDependency(trailBucket.policy);
    }

    const databaseName = Names.uniqueResourceName(this, {
      maxLength: 120,
      separator: "_",
    }).toLowerCase();
    const evidenceDatabase = new CfnDatabase(this, "EvidenceDatabase", {
      catalogId: Aws.ACCOUNT_ID,
      databaseInput: {
        name: databaseName,
        description:
          "Catalog for sanitized SHAPE partner lifecycle evidence only.",
      },
    });
    const lifecycleTable = new CfnTable(this, "LifecycleEventsTable", {
      catalogId: Aws.ACCOUNT_ID,
      databaseName: evidenceDatabase.ref,
      tableInput: {
        name: "shape_lifecycle_events",
        description:
          "Append-only shape.events.v1 lifecycle facts. No customer material.",
        tableType: "EXTERNAL_TABLE",
        parameters: {
          classification: "json",
          EXTERNAL: "TRUE",
        },
        storageDescriptor: {
          location: evidenceBucket.s3UrlForObject("events/"),
          inputFormat: "org.apache.hadoop.mapred.TextInputFormat",
          outputFormat:
            "org.apache.hadoop.hive.ql.io.HiveIgnoreKeyTextOutputFormat",
          serdeInfo: {
            serializationLibrary: "org.openx.data.jsonserde.JsonSerDe",
          },
          columns: [
            { name: "schemaversion", type: "string" },
            { name: "eventid", type: "string" },
            { name: "eventtype", type: "string" },
            { name: "occurredat", type: "string" },
            { name: "assetref", type: "string" },
            { name: "podalias", type: "string" },
            { name: "engagementref", type: "string" },
            { name: "source", type: "string" },
            { name: "activationmode", type: "string" },
            { name: "proofresult", type: "string" },
            { name: "attestationref", type: "string" },
          ],
        },
      },
    });
    lifecycleTable.addResourceDependency(evidenceDatabase);

    const workGroupName = Names.uniqueResourceName(this, {
      maxLength: 100,
      separator: "-",
    });
    const queryWorkGroup = new CfnWorkGroup(this, "PortfolioQueryWorkGroup", {
      name: workGroupName,
      description: "Read-only aggregate queries over partner-safe evidence.",
      state: "ENABLED",
      recursiveDeleteOption: false,
      workGroupConfiguration: {
        enforceWorkGroupConfiguration: true,
        publishCloudWatchMetricsEnabled: true,
        bytesScannedCutoffPerQuery: 1_073_741_824,
        resultConfiguration: {
          outputLocation: evidenceBucket.s3UrlForObject("query-results/"),
          encryptionConfiguration: {
            encryptionOption: "SSE_KMS",
            kmsKey: dataKey.keyArn,
          },
        },
      },
    });

    const aggregateQuery = new CfnNamedQuery(this, "PortfolioAggregateQuery", {
      database: evidenceDatabase.ref,
      workGroup: queryWorkGroup.ref,
      name: "shape_portfolio_activation_and_proof",
      description:
        "Aggregates activation and proof separately by stable asset and version.",
      queryString: [
        "SELECT",
        "  split_part(assetref, '@', 1) AS stable_asset_id,",
        "  split_part(assetref, '@', 2) AS asset_version,",
        "  count_if(eventtype = 'SHAPE.AssetActivated') AS activated_count,",
        "  count_if(eventtype = 'SHAPE.AssetProven' AND proofresult = 'PROVEN') AS proven_count,",
        "  count(DISTINCT CASE WHEN eventtype = 'SHAPE.AssetActivated' THEN podalias END) AS activating_pods,",
        "  max(from_iso8601_timestamp(occurredat)) AS last_observed_at",
        "FROM (",
        "  SELECT * FROM (",
        "    SELECT *, row_number() OVER (PARTITION BY eventid ORDER BY occurredat DESC) AS event_row",
        "    FROM shape_lifecycle_events",
        "  ) WHERE event_row = 1",
        ")",
        "GROUP BY 1, 2",
        "ORDER BY 1, 2",
      ].join("\n"),
    });
    aggregateQuery.addResourceDependency(lifecycleTable);
    aggregateQuery.addResourceDependency(queryWorkGroup);

    const queryRole = new Role(this, "PortfolioQueryRole", {
      assumedBy: rolePrincipal,
      description:
        "Runs read-only Athena aggregates over sanitized partner evidence.",
    });
    queryRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [
          "athena:GetQueryExecution",
          "athena:GetQueryResults",
          "athena:GetWorkGroup",
          "athena:StartQueryExecution",
        ],
        resources: [
          this.formatArn({
            service: "athena",
            resource: "workgroup",
            resourceName: workGroupName,
          }),
        ],
      }),
    );
    queryRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [
          "athena:BatchGetNamedQuery",
          "athena:GetNamedQuery",
          "athena:ListNamedQueries",
        ],
        resources: ["*"],
      }),
    );
    queryRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [
          "glue:GetDatabase",
          "glue:GetDatabases",
          "glue:GetPartition",
          "glue:GetPartitions",
          "glue:GetTable",
          "glue:GetTables",
        ],
        resources: [
          this.formatArn({ service: "glue", resource: "catalog" }),
          this.formatArn({
            service: "glue",
            resource: "database",
            resourceName: databaseName,
          }),
          this.formatArn({
            service: "glue",
            resource: "table",
            resourceName: `${databaseName}/shape_lifecycle_events`,
          }),
        ],
      }),
    );
    evidenceBucket.grantRead(queryRole, EVENT_PREFIX);
    evidenceBucket.grantRead(queryRole, ATTESTATION_PREFIX);
    evidenceBucket.grantReadWrite(queryRole, QUERY_RESULTS_PREFIX);

    const consumerPermissionArn = this.formatArn({
      service: "ram",
      region: "",
      account: "aws",
      resource: "permission",
      resourceName: "AWSRAMPermissionAgentRegistryForConsumer",
    });
    const consumerShare = new CfnResourceShare(this, "ConsumerShare", {
      name: Names.uniqueResourceName(this, {
        maxLength: 64,
        separator: "-",
      }),
      allowExternalPrincipals: true,
      principals: [consumerSharePrincipal.valueAsString],
      resourceArns: [registryArn],
      permissionArns: [consumerPermissionArn],
      tags: [
        { key: "Project", value: "SHAPE" },
        { key: "Access", value: "Consumer" },
      ],
    });
    consumerShare.cfnOptions.condition = createConsumerShare;
    consumerShare.addResourceDependency(registry);
    const shareOutput = new CfnOutput(this, "ConsumerShareArn", {
      value: consumerShare.ref,
      description: "Exact customer catalog share created by this stack.",
    });
    shareOutput.condition = createConsumerShare;

    new CfnOutput(this, "RegistryId", {
      value: registry.attrRegistryId,
      description: "Identifier used by Registry control and discovery APIs.",
    });
    new CfnOutput(this, "RegistryArn", {
      value: registryArn,
      description: "Partner-owned Agent Registry ARN.",
    });
    new CfnOutput(this, "ArtifactBucketName", {
      value: artifactBucket.bucketName,
      description: "Versioned store for partner-owned reusable artifacts.",
    });
    new CfnOutput(this, "EvidenceBucketName", {
      value: evidenceBucket.bucketName,
      description: "Partner-safe lifecycle evidence store.",
    });
    new CfnOutput(this, "ConsumerRoleArn", {
      value: consumerRole.roleArn,
      description: "Partner-pod approved-record discovery role.",
    });
    new CfnOutput(this, "PortfolioArtifactReaderRoleArn", {
      value: portfolioArtifactReader.roleArn,
      description:
        "Partner-pod exact-artifact reader, separate from Registry discovery.",
    });
    const artifactReaderOutput = new CfnOutput(
      this,
      "CustomerArtifactReaderRoleArn",
      {
        value: customerArtifactReader.attrArn,
        description:
          "Optional partner-side exact-artifact reader assumed by the approved customer role.",
      },
    );
    artifactReaderOutput.condition = createArtifactReader;
    new CfnOutput(this, "PublisherRoleArn", {
      value: publisherRole.roleArn,
      description: "Draft publication and submission role.",
    });
    new CfnOutput(this, "CuratorRoleArn", {
      value: curatorRole.roleArn,
      description: "Record approval and deprecation role.",
    });
    new CfnOutput(this, "EvidenceWriterRoleArn", {
      value: evidenceWriterRole.roleArn,
      description: "Sanitized lifecycle evidence writer role.",
    });
    new CfnOutput(this, "PortfolioQueryRoleArn", {
      value: queryRole.roleArn,
      description: "Read-only leader and curator portfolio query role.",
    });
    new CfnOutput(this, "PortfolioQueryWorkGroupName", {
      value: queryWorkGroup.ref,
      description: "Athena workgroup for partner portfolio aggregates.",
    });
  }
}
