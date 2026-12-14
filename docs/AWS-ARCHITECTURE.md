# SHAPE AWS architecture

The partner owns the catalog and reusable packages. The customer controls its
project, credentials and execution. SHAPE runs beside the builder; it is not
a hosted AWS service.

![Editable AWS architecture showing the partner's Agent Registry and S3 bundles, separate IAM/RAM permissions, and the customer's coding agent connected to Registry MCP and SHAPE. Selected assets enter the customer repository; AWS execution is optional.](images/shape-aws-architecture.svg)

[Open the editable SVG](images/shape-aws-architecture.svg).
For sequences rather than topology, see the separate
[publish/curate and discover/activate flows](DATA-FLOWS.md).

The **code repository** is development source in the partner authoring
workspace, outside the AWS-account boundary. An operator uses normal authorized
Git tools to obtain a local checkout; SHAPE packages selected reusable content
for versioned S3 publication. Repository access is separate from Registry/RAM
permissions. The diagram does not imply direct customer retrieval from GitHub,
GitLab or another repository through SHAPE.

## Two stores, two coding-agent connections

The partner's core AWS resources are:

- **AWS Agent Registry:** the catalog, native descriptors, discovery and actual
  submission/approval state.
- **Amazon S3:** private, versioned bundles used by the current SHAPE delivery
  path. Packages carry working content and reuse context; see
  [what an asset contains](ASSET-ANATOMY.md).

The customer's coding agent connects to:

- **Registry MCP**, through AWS's official SigV4 proxy, using a customer
  catalog-reader identity to query the shared partner Registry.
- **SHAPE MCP**, running locally, to refresh exact approved metadata through
  the AWS adapter, verify artifact integrity, prepare installation plans and
  apply the approved changes while preserving origin and decisions.

The coding agent's configured model reasons about the problem and chooses
tools. SHAPE's core does not call a model. The same core operations are available
through CLI and TypeScript API. A customer-owned Registry is not required.
The workspace may be a workstation or a customer-controlled host.

## Permissions stay separate

AWS RAM shares the partner Registry using the consumer permission, with customer
IAM granting the agreed discovery/MCP access. That does not grant S3 reads.
Artifact access uses a separately authorized identity—for example a
prefix-scoped partner role assumed through STS with the agreed external ID.
Neither permission grants customer deployment rights.

Follow [IAM and RAM setup](CROSS-ACCOUNT-ACCESS.md) for the exact partner and
customer steps. Acceptance of a RAM share is not consent to install or execute.
Shared Registry search/list can expose all approved records in that Registry;
choose a recipient-safe catalog, not a metadata filter as an isolation boundary.

## Supporting resources, not extra builder steps

The compact diagram groups these resources so they do not obscure the main
architecture. They remain part of the reference implementation:

| Reference area              | Resources and purpose                                                                                                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Partner security and audit  | KMS encryption, separate IAM roles, CloudTrail and private trail/access-log S3 stores.                                                                                                      |
| Optional partner reporting  | Evidence S3, Glue and Athena for explicitly permitted sanitized evidence. The supplied partner template creates them; reporting is optional to the SHAPE pattern.                           |
| Optional customer execution | The AgentCore reference, Lambda tools, runtime data and CloudWatch traces, or the customer's own runtime. Uses separate execution authority, model configuration and a trusted native gate. |

The [partner stack](../infra/partner/src/partner-portfolio-stack.ts) is the
complete deployable resource definition. An existing customer can use the
[workspace access stack](../infra/customer-fixture/src/fde-workspace-access-stack.ts)
without deploying the synthetic customer-foundation fixture. Adapt templates
or use equivalent existing infrastructure; native execution is not a prerequisite
for catalog discovery and installation.

## What crosses the boundary

Discovery sends an authorized query and authentication metadata to the partner
Registry. Artifact reads bring the selected immutable bytes into the customer
workspace. Returned metadata and code remain untrusted input even when approved.
Activation does not automatically export customer business data or raw proof.

Returning learning requires separate disclosure permission and partner
publication/review authority. It is not part of this diagram's activation path.
See [customer trust boundaries](CUSTOMER-TRUST-BOUNDARY.md).

## Source and scope

Core, CLI and MCP live in `packages`; AWS bindings in `integrations/aws`;
examples in `assets` and `reference`; deployable templates in `infra`. No core
module requires personal recording state or author credentials. Install from
the source checkout with its `contracts` schemas, not a copied `dist` alone.

This diagram shows the current SHAPE integration, not every native Registry
artifact option. GitHub development is supported through local checkout;
SHAPE activation currently retrieves S3 bundles. Generic curator content review
is a separate operator step. See [known limitations](KNOWN-LIMITATIONS.md),
[native execution](NATIVE-REFERENCE.md) and [release limits](RELEASE-READINESS.md).

AWS behavior is grounded in the official
[Registry sharing](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/registry-cross-account-sharing.html),
[IAM](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/registry-iam-permissions.html)
and [Registry MCP](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/registry-mcp-endpoint.html)
documentation. [SVG editing and official icon attribution](images/README.md)
explain the editable source and the AI-category icon used for Agent Registry.
