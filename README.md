# SHAPE on AWS

> This is sample code, for non-production usage. You should work with your security and legal teams to meet your organizational security, regulatory and compliance requirements before deployment.

**Help the next delivery pod start ahead, with reusable harness assets and the
decisions behind them.**

A repository can tell an engineer what was built. It rarely explains why a team
chose it, when it fits, what it depends on or what still needs validation.
Those details matter when another team wants to reuse the work.

SHAPE is a reference implementation for Forward Deployed Engineering (FDE)
teams to catalog, discover and reuse harness assets through their coding
agents. Skills, tools, agents, steering guidance, domain models, evaluations
and blueprints can carry a reuse contract: ownership, exact versions,
applicability, dependencies, decision rationale and validation expectations.

SHAPE stands for **System for Harness Asset Portability and Evidence**. It
complements AWS Agent Registry and source control; it does not replace them.
Partners can take the approach, the code or both, then extend it for their own
delivery practices.

## Get started

You need a clean checkout, a signed-in AWS profile with administrator-approved
deployment permissions, and a coding agent that supports MCP tools and human
approval forms. Use a sandbox account for your first evaluation.

From the repository root:

```sh
./install-shape.sh
~/.local/share/shape/bin/shape configure
```

The installer prepares the local software and asks before downloading missing
prerequisites. Guided configuration creates the AWS resources, sets up separate
reader, publisher and curator roles, and produces ready-to-copy MCP settings.
It asks before AWS or local AWS-profile changes. AWS charges apply.

Choose either:

- **One-account evaluation:** try submission, approval, discovery and activation
  in one account, using separate roles.
- **Partner/customer setup:** deploy the partner catalog and customer access
  role, configure cross-account sharing and artifact access, and approve the
  share in the customer account. The customer does not need its own Registry.

Copy the generated MCP entries into your coding agent and reload it. Both
`shape` and AWS's official `agent-registry` server should connect.

The [installation guide](docs/INSTALLATION.md) walks through both paths,
optional sample assets and cleanup. To connect an existing enterprise catalog,
use [advanced installation](docs/ADVANCED-INSTALLATION.md).

## Use a problem, not a sequence of tool names

With the connections and permissions configured, ask your coding agent:

> I need to investigate supplier invoices where quantities or prices differ
> from the purchase order or goods receipt. What reusable assets fit this
> problem? Show the relevant decisions, dependencies and limitations.

Then:

> Bring the suitable approved assets into this project. Show the exact versions
> and proposed file changes before asking me to approve.

The coding agent interprets the request and orchestrates the tools. Agent
Registry provides discovery and approval state. SHAPE verifies selected
artifact versions and digests, prepares an installation plan, stages file
conflicts for review and records activation provenance. Deployment and workload
validation remain explicit, customer-authorized steps.

The maintained workflows are also available through the CLI and TypeScript
API. Coding-agent use is not a separate demo implementation.

## One loop, two teams

![A partner maintains reviewed assets and decisions. A delivery pod discovers and activates selected versions in a customer project. Only permitted improvements return through partner review.](docs/images/shape-reuse-loop.svg)

**The partner publishes and curates.** A builder prepares reusable content,
metadata, decisions and tests. SHAPE packages it into private, versioned S3
storage and submits its metadata to Agent Registry. A curator reviews the
content separately and uses authorized Registry or SHAPE controls to approve
the record.

**The delivery pod discovers and adapts.** From its coding agent, the pod finds
approved assets, examines their fit and rationale, and approves a scoped
activation plan. The pod adapts and validates the selected assets in the
customer environment.

**Permitted learning returns deliberately.** Partner-owned or independently
reproduced improvements can be prepared as new versions with their rationale
and checks, then submitted for review. Customer source, data and execution
traces are not automatically exported.

Catalog approval, activation, successful execution and proven reuse are
different states. SHAPE does not treat an upload as evidence of compounding.

## What travels with an asset?

An asset can include:

- **Working content:** instructions, source, configuration, tests or a blueprint.
- **A reuse contract:** owner, license, version, applicability, prerequisites,
  dependencies and known limitations.
- **Decision context:** the problem, choice, alternatives, consequences and
  evidence gaps. A decision record can be a separately versioned asset.
- **Activation instructions:** where selected files belong and how conflicts
  are handled.
- **Validation expectations:** what the next pod must check, distinct from
  evidence that a check has actually passed.

The [asset anatomy guide](docs/ASSET-ANATOMY.md) shows real files and all nine
built-in asset kinds. Steering content is represented as a delivery guide;
client-specific steering loading is not automatic. Related assets are
composed explicitly by the supplied blueprint recipes.

### Optional example: invoice exceptions

The installer can add eight synthetic assets for investigating invoice
quantity and price differences. This is a small part of **procure-to-pay**:
ordering goods or services, checking receipts and handling supplier invoices.
No licensed SAP environment is required.

<details>
<summary>What does the example contain?</summary>

A triage skill, SAP-shaped MCP connector, domain definitions, evaluation pack,
policy pack, steering guide, decision record and harness blueprint.

For example, the decision record explains why a comparison uses both percentage
and absolute tolerance caps, and when incomplete evidence requires escalation.
It does not supply customer accounting thresholds or authorize payment.

Submission and curator approval are separate steps. Installing the example
does not mean it was independently reviewed, used by another partner or proven
in production.

</details>

## Frequently asked questions

<details>
<summary>Do we have to adopt SHAPE to use this approach?</summary>

No. The goal is that pods can discover reusable harness assets from their coding
agents, understand the decisions behind them, publish and curate improvements,
and retain evidence of use. Adopt this implementation, extend it or build an
equivalent system using the same principles.

</details>

<details>
<summary>Does this transfer assets paid for by a customer to the partner?</summary>

No automatic transfer is provided, and SHAPE does not establish ownership or
disclosure rights. Publish only material the organization is entitled and
authorized to share.

Suitable candidates might be a partner-owned pagination/retry helper tested
against synthetic API responses, or an independently authored evaluation pack
and its rationale. Customer code, invoices, mappings, endpoints, credentials,
business rules and raw traces stay out. Removing names alone does not establish
permission to reuse something.

</details>

<details>
<summary>Is this production-ready?</summary>

No. It is working reference code, not a turnkey production service. Review and
adapt its security, IAM, operations, integrations and validation for your
organization. See [release readiness](docs/RELEASE-READINESS.md) for the tested
scope and remaining boundaries.

</details>

<details>
<summary>Can a customer use SHAPE internally?</summary>

Yes. An organization can operate its own catalog and separate builder, curator
and consumer responsibilities. The partner/customer labels illustrate one
deployment pattern; they do not require two different companies.

</details>

<details>
<summary>Why not just use GitHub and Agent Registry?</summary>

Keep using them. GitHub holds development source; Agent Registry owns catalog
records, discovery and approval. SHAPE adds reuse contracts and verified,
reviewable activation into a project. This version delivers published bundles
through S3. See [known limitations](docs/KNOWN-LIMITATIONS.md) for direct
repository delivery and the separate curator content-review procedure.

</details>

<details>
<summary>Does an approved asset mean it is right for my customer?</summary>

No. Approval means an authorized curator approved the Registry record. The
consumer must still assess applicability, review the exact proposed changes,
and validate the asset in its own environment. A declared evaluation
requirement is not a passing evaluation result.

</details>

<details>
<summary>Does SHAPE automatically accumulate the context of every reuse?</summary>

No. This version supports prepared asset contracts, versioned decision records,
customer-local provenance and reviewed publication of improvements. A guided
first-contribution wizard and a dedicated workflow for accumulating separately
curated reuse notes against an unchanged asset are not included. Capture that
learning deliberately; do not assume use of the catalog creates it.

</details>

<details>
<summary>Which model does SHAPE use?</summary>

SHAPE's core does not embed a language model. Discovery conversations use the
model configured in your coding agent.

The separate native AgentCore invoice-exception runtime example currently
defaults to Moonshot AI Kimi K3 (`us.moonshotai.kimi-k3`). Its materialization
command accepts an operator-selected Bedrock model or inference profile with
`--model-id`. Model access, IAM, Region support and workload behavior must be
validated for the selection. See [native execution](docs/NATIVE-REFERENCE.md).

</details>

## Explore the implementation

- [Command reference](docs/COMMAND-REFERENCE.md): CLI, API and MCP operations.
- [AWS architecture](docs/AWS-ARCHITECTURE.md) and [data flows](docs/DATA-FLOWS.md).
- [Partner setup](docs/PARTNER-SETUP.md): publishing and curation.
- [Customer setup](docs/CUSTOMER-SETUP.md) and [cross-account IAM/RAM](docs/CROSS-ACCOUNT-ACCESS.md).
- [Sample usage](docs/SAMPLE-USAGE.md) and [partner extensions](docs/PARTNER-ADOPTION.md).
- [All documentation](docs/README.md).

## Develop and test

For source development, use Node.js 22.23.2, npm 10.9.8, Python 3.12 and uv
0.12.6. See [compatibility](docs/COMPATIBILITY.md) for supported alternatives.

```sh
npm ci
UV_CACHE_DIR=.uv-cache uv sync --locked
npm run verify
```

Do not skip install scripts. Functional test success is not security or
publication approval.

## License

[MIT No Attribution (MIT-0)](LICENSE).
