# Partner and customer IAM / RAM setup

For automated deployment with reviewed defaults, use
[partner/customer guided setup](INSTALLATION.md). This is the detailed
account-by-account reference for administrators and existing environments.

This guide connects a customer-owned reader to a partner-owned Agent Registry.
It uses AWS IAM authorization, AWS RAM sharing and separately authorized S3
artifact access. All account IDs, names, profiles and paths below are placeholders.
Do not put credentials or completed customer configuration in Git.

## Who configures what

| Partner administrator                                                        | Customer administrator                                                                  |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Create or select a `READY` Registry and safe catalog audience.               | Agree the exact partner Registry ARN and Region.                                        |
| Keep publisher and curator authority separate.                               | Authorize a customer-owned discovery identity.                                          |
| Share Registry through RAM with the Consumer permission.                     | Accept the exact invitation when required.                                              |
| Configure a narrow artifact-reader role trusted to the agreed customer role. | Permit assumption of that exact role with the agreed external ID.                       |
| Maintain private versioned artifacts and audit.                              | Keep local profiles, repository scope and execution permissions under customer control. |

The customer does **not** create a Registry for this flow. If it already has a
separate catalog, keep that catalog separate unless explicitly integrating it.
Both MCP panes point to the partner's Registry; their authorized profiles differ.
No partner identity is granted access to the customer's systems by these steps.

## 1. Partner: provision or identify the resources

Review the [complete reference architecture](AWS-ARCHITECTURE.md) first. The
supplied partner template includes audit and reporting resources as well as the
catalog. Check Region availability, quotas, costs and your deployment policy.
Do not remove existing trails or disable logging to make a deployment fit.

Use a dedicated authorized infrastructure operator. Registry lifecycle requires
Registry actions plus AgentCore workload-identity actions and service-linked-role
creation; ordinary reader permissions are insufficient. See
[AWS Registry IAM requirements](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/registry-iam-permissions.html).

For a new, explicitly owned reference stack:

```sh
npm run build:infra
node infra/partner/dist/app.js
aws cloudformation deploy --profile PARTNER_OPERATOR_PROFILE --region AWS_REGION \
  --stack-name PARTNER_STACK_NAME \
  --template-file cdk.out/ShapePartnerPortfolio.template.json \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides RegistryName=PARTNER_REGISTRY_NAME
```

This makes AWS resources and can incur charges. Omitted share/trust parameters
default to empty, so no customer access is granted yet. Reuse equivalent existing
resources instead if appropriate. Review templates/change sets before applying.

Read the stack outputs locally:

```sh
aws cloudformation describe-stacks --profile PARTNER_OPERATOR_PROFILE \
  --region AWS_REGION --stack-name PARTNER_STACK_NAME \
  --query 'Stacks[0].Outputs'
```

Retain `RegistryId`, `RegistryArn`, `ArtifactBucketName`, `PublisherRoleArn`,
`CuratorRoleArn` and the other required outputs outside Git and recordings.
Wait for the Registry to be `READY`.

Partner publishing permits creation and submission, not approval. The supplied
curator role permits record review and `UpdateRegistryRecordStatus`. The customer
reader receives neither. The template's account-root trusts still require an
identity policy allowing assumption; for production, review/tighten trusts to
your actual workforce or workload principals rather than treating this template
as your final organization policy.

## 2. Customer: authorize a dedicated workspace reader

Agree a customer role name, exact partner Registry ID, partner artifact-reader
role name and external ID. The external ID is a trust condition, not an access
key or substitute for the authenticated principal. Retain it in private
configuration, never in a prompt or public example.

The supplied customer access template can create the role:

```sh
node infra/customer-fixture/dist/app.js
aws cloudformation deploy --profile CUSTOMER_ADMIN_PROFILE --region AWS_REGION \
  --stack-name CUSTOMER_ACCESS_STACK_NAME \
  --template-file cdk.out/customer-fixture/CustomerFdeWorkspaceAccess.template.json \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides \
    PartnerAccountId=PARTNER_ACCOUNT_ID \
    PartnerRegistryId=PARTNER_REGISTRY_ID \
    WorkspaceRoleName=CUSTOMER_READER_ROLE_NAME \
    PartnerArtifactReaderRoleName=PARTNER_ARTIFACT_READER_ROLE_NAME \
    ArtifactReaderExternalId=AGREED_EXTERNAL_ID
```

Only deploy the access template. The app also synthesizes
`ExistingCustomerFoundation`, a synthetic fixture which is not required for
an existing customer. Configure your real source identity's `sts:AssumeRole`
permission on this customer role and review its trust. Prefer your approved
deployment system's secure parameter input over putting real values into shell
history.

If configuring an existing customer role instead, its reader policy is:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "agent-registry:InvokeRegistryMcp",
        "agent-registry:SearchDiscoverableRegistryRecords",
        "agent-registry:ListDiscoverableRegistryRecords"
      ],
      "Resource": "arn:aws:agent-registry:AWS_REGION:PARTNER_ACCOUNT_ID:registry/PARTNER_REGISTRY_ID"
    },
    {
      "Effect": "Allow",
      "Action": "agent-registry:GetDiscoverableRegistryRecord",
      "Resource": "arn:aws:agent-registry:AWS_REGION:PARTNER_ACCOUNT_ID:registry/PARTNER_REGISTRY_ID/record/*"
    },
    {
      "Effect": "Allow",
      "Action": "sts:AssumeRole",
      "Resource": "arn:aws:iam::PARTNER_ACCOUNT_ID:role/PARTNER_ARTIFACT_READER_ROLE_NAME",
      "Condition": {
        "StringEquals": { "sts:ExternalId": "AGREED_EXTERNAL_ID" }
      }
    }
  ]
}
```

Adjust the ARN partition if using another AWS partition. SCPs, permission
boundaries, session policies and explicit denies still apply. RAM alone does not
grant an unprivileged customer identity permission to call the APIs.
`BatchGetDiscoverableRegistryRecord` is authorized by
`GetDiscoverableRegistryRecord`, not a separate batch IAM action.

## 3. Partner: share the catalog and authorize artifacts

After the exact customer reader role exists, update only your owned partner stack
with:

| Parameter                    | Agreed value                                    |
| ---------------------------- | ----------------------------------------------- |
| `ConsumerSharePrincipal`     | Customer AWS account ID                         |
| `ArtifactReaderPrincipalArn` | Exact customer workspace reader role ARN        |
| `ArtifactReaderExternalId`   | Same agreed external ID                         |
| `ArtifactReaderRoleName`     | Same partner artifact-reader role name          |
| `CustomerArtifactPrefix`     | Recipient-safe prefix, such as `artifacts/p2p/` |

Use the original template and reviewed change set. Preserve the intended
`RegistryName` and existing settings. The stack creates the RAM share and artifact
role independently; the external ID and principal are both needed for the latter.
Do not also create a second manual share for the same template-managed setup.

For an existing Registry not managed by this stack, the partner can share it
directly:

```sh
aws ram create-resource-share --profile PARTNER_SHARE_ADMIN_PROFILE \
  --region AWS_REGION --name SHARE_NAME \
  --resource-arns arn:aws:agent-registry:AWS_REGION:PARTNER_ACCOUNT_ID:registry/PARTNER_REGISTRY_ID \
  --principals CUSTOMER_ACCOUNT_ID \
  --permission-arns arn:aws:ram::aws:permission/AWSRAMPermissionAgentRegistryForConsumer \
  --allow-external-principals
```

Use `--no-allow-external-principals` for an organization-only share.
The owner needs the relevant RAM administration actions and
`agent-registry:PutResourcePolicy`. The default
`AWSRAMDefaultPermissionAgentRegistryReadOnly` does **not** grant MCP invocation.
Choose `AWSRAMPermissionAgentRegistryForConsumer` for customer discovery, not
Publisher or Admin.

The separate partner artifact role trusts only the exact approved customer role:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "AWS": "arn:aws:iam::CUSTOMER_ACCOUNT_ID:role/CUSTOMER_READER_ROLE_NAME"
      },
      "Action": "sts:AssumeRole",
      "Condition": {
        "StringEquals": { "sts:ExternalId": "AGREED_EXTERNAL_ID" }
      }
    }
  ]
}
```

Attach this narrow permission policy to that partner role, substituting your
approved prefix if different:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "s3:GetObjectVersion",
      "Resource": "arn:aws:s3:::PARTNER_ARTIFACT_BUCKET/artifacts/p2p/*"
    },
    {
      "Effect": "Allow",
      "Action": "kms:Decrypt",
      "Resource": "arn:aws:kms:AWS_REGION:PARTNER_ACCOUNT_ID:key/ARTIFACT_KEY_ID",
      "Condition": {
        "StringEquals": { "kms:ViaService": "s3.AWS_REGION.amazonaws.com" }
      }
    }
  ]
}
```

The KMS key policy must allow that role through the
account's approved IAM/key-policy arrangement. S3 public access remains blocked.
This grants reads across the agreed prefix; SHAPE separately binds each requested
object version and digest. It is not per-object IAM consent.

Keep drafts, other customers' code and unapproved source out of the readable
prefix. Registry sharing grants no S3/KMS access, and S3 access grants no Registry
curation. See the actual [partner template](../infra/partner/src/partner-portfolio-stack.ts)
for the complete generated policies.

## 4. Customer: accept the matching share

The customer share administrator needs `ram:GetResourceShareInvitations` and
`ram:AcceptResourceShareInvitation`. These are setup permissions, not requirements
for the daily catalog reader.

```sh
aws ram get-resource-share-invitations --profile CUSTOMER_SHARE_ADMIN_PROFILE \
  --region AWS_REGION
```

Review the owner account, share and Registry before accepting only its exact
invitation:

```sh
aws ram accept-resource-share-invitation --profile CUSTOMER_SHARE_ADMIN_PROFILE \
  --region AWS_REGION --resource-share-invitation-arn EXACT_INVITATION_ARN
```

For accounts in the same organization with RAM organization sharing enabled,
acceptance is automatic. Allow permission propagation before testing.

## 5. Customer: use local named profiles, then connect MCP

Keep your already-approved source profile in the normal local AWS configuration.
Add a reader role profile, with no literal access keys:

```ini
[profile CUSTOMER_CATALOG_READER_PROFILE]
source_profile = CUSTOMER_APPROVED_SOURCE_PROFILE
role_arn = arn:aws:iam::CUSTOMER_ACCOUNT_ID:role/CUSTOMER_READER_ROLE_NAME
region = AWS_REGION
```

`CUSTOMER_APPROVED_SOURCE_PROFILE` can use your organization's SSO or credential
provider. If it already represents the reader role, use that profile directly.
Do not copy partner credentials or put a credential process in the sample code.

The SHAPE private workflow configuration uses that same `catalogProfile`.
Its `artifactReaderRoleArn` and external ID bind the separate partner role.
The adapter obtains credentials in memory. It creates no IAM, RAM or profiles.
See [customer setup](CUSTOMER-SETUP.md) for the placeholder MCP blocks.
Registry MCP uses the partner **ID** in its endpoint path; cross-account AWS
discovery CLI calls below use the full partner **ARN**.

## 6. Verify access and the actual coding-agent path

Read-only identity and discovery checks:

```sh
aws sts get-caller-identity --profile CUSTOMER_CATALOG_READER_PROFILE
aws agent-registry list-discoverable-registry-records \
  --profile CUSTOMER_CATALOG_READER_PROFILE --region AWS_REGION \
  --registry-id arn:aws:agent-registry:AWS_REGION:PARTNER_ACCOUNT_ID:registry/PARTNER_REGISTRY_ID
```

Confirm the role belongs to the customer account and the discovered records are
the intended partner catalog. Then verify both MCP servers actually initialize
inside your chosen coding agent, list tools and complete a real discovery call.
An AWS SDK/CLI result alone does not qualify the MCP client.

Before use, test the approved negative controls: no publication or curation
under the reader; no unrelated Registry; wrong external ID denied; out-of-prefix
artifact denied; changed digest fails; unsupported or declined human approval
does not install. Do not attempt mutations on real approved records as a test.
Use a dedicated approved test context and inspect actual service errors privately.

If listing works but MCP does not, check both `InvokeRegistryMcp` in customer IAM
and the RAM Consumer permission, then profile resolution, tokens, Region,
Registry ID, proxy startup and client protocol support. If artifacts fail, inspect
the separate STS trust, external ID, prefix and KMS policy. Do not broaden grants
or borrow a default profile to hide the problem.

## 7. Revoke independently

The partner can disassociate the exact customer principal from the RAM share.
The customer can remove its reader's IAM permission or role access. Revoke
artifact-role trust separately; RAM revocation does not revoke S3 access.
Previously downloaded bytes are not remotely deleted by either action.
Existing STS sessions and policy propagation need consideration in your revocation
plan. Review retained resources and costs before cleanup; the reference storage
uses retain policies and cleanup is not automatic.

## Authoritative AWS references

- [Registry sharing and RAM permissions](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/registry-cross-account-sharing.html)
- [Registry IAM and search visibility](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/registry-iam-permissions.html)
- [Official Registry MCP endpoint and SigV4 proxy](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/registry-mcp-endpoint.html)

Search/list expose every approved record in a shared Registry, even if individual
get operations are denied. Record filters are not tenant isolation. RAM invitation
acceptance, selection approval, installation approval, native execution authority
and permission to return learning are distinct decisions.
