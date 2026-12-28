# SHAPE on AWS

> This is sample code, for non-production usage. You should work with your security and legal teams to meet your organizational security, regulatory and compliance requirements before deployment.

**Help the next delivery team start with what your firm has already learned.**

A consulting partner’s Forward Deployed Engineering (FDE) pod helps a
manufacturer’s finance team build an agent to investigate supplier invoices.

To avoid reviewing every minor difference, the finance team lets some invoices
exceed the purchase order amount. But a flat 1% allowance could let an extra
$10,000 on a $1 million order go unreviewed.

The pod designs the agent to flag an invoice if the difference exceeds
either a percentage limit or a dollar limit. It documents
[why either check alone can fail](assets/p2p/decision-record-three-way-match-tolerance/DECISION.md).

Six weeks later, another pod at the same consulting firm starts work for a
different customer. An engineer asks their coding agent:

> How have other teams reduced manual invoice reviews without missing large
> overcharges? What can we reuse?

SHAPE helps the second pod find the approved invoice blueprint, understand
the decision and review the exact versions of the skill, policy and tests.
The pod reuses the checks, but sets and tests new limits with its own
customer. The manufacturer’s rules and data stay private.

Sharing an accelerator gives the next team code to start from. SHAPE also
helps the team decide **when to use it, when not to, and what still needs
validation**. As pods contribute permitted improvements and evidence, the
firm can show which versions teams validated across engagements, rather
than just how many assets it published.

SHAPE stands for **System for Harness Asset Portability and Evidence**.
This open-source reference implementation works with AWS Agent Registry,
source control and the coding agents your teams already use.

![Pod A packages an invoice skill and its rationale for review. Pod B finds the approved version in the partner catalog, adapts and tests it, and can contribute a new test without sharing customer data.](docs/images/shape-reuse-loop.svg)

## Start with your task

**I built something another pod could use.** [Prepare a contribution locally](docs/INTAKE.md).
Point your coding agent at an existing skill or agent card. The intake skill
guides you through capturing the decisions and reviewing the files. No AWS
account is needed to validate the draft.

**I'm starting an engagement.** [Try the invoice example in an AWS sandbox](#get-started).
Describe the problem, inspect the reasoning and preview the proposed changes
before deciding what to bring into your project.

**I improved an asset.** [Prepare a new version for review](docs/PARTNER-ADOPTION.md#return-permitted-learning-not-customer-work).
Explain what changed and why, include the checks, and share only material
you have permission to contribute.

## What you can reuse

- **Skills, agent definitions, and MCP servers or connectors** provide reusable
  capabilities.
- **Steering or delivery guides, domain and context packs, evaluation packs,
  policy packs, and decision records** carry guidance, controls, and rationale.
- **Harness blueprints** provide application code, configuration, and a recipe
  that brings specific versions of related assets into the project.

The same catalog can hold individual assets and blueprints that assemble them
into a working starting point. See [asset anatomy](docs/ASSET-ANATOMY.md) for
sample files and the metadata that travels with them.

## Get started

Start with **One-account evaluation** in an AWS sandbox. You'll need a clean
checkout, a signed-in AWS profile authorized to deploy the resources, and a
coding agent that supports MCP tools and human approval forms. Run these commands
from the repository root.

```sh
./install-shape.sh
~/.local/share/shape/bin/shape configure
```

1. **Set up the sandbox.** The installer prepares its software and asks before
   downloading missing prerequisites. Guided setup previews AWS resources,
   separate reader, publisher, and curator roles, and local AWS profile changes
   for your approval. AWS charges apply.
2. **Try the sample catalog.** Choose the [optional sample assets](#try-the-bundled-example)
   and review them as curator so the approved versions are discoverable.
3. **Connect your coding agent.** Copy the generated `shape` and AWS
   `agent-registry` MCP entries for the delivery pod into your coding agent's
   configuration. Start the agent from the project printed by setup and check
   that both servers connect. Then try the prompts below.

The [installation guide](docs/INSTALLATION.md) covers the one-account trial,
partner/customer setup across two accounts, and cleanup. Use
[advanced installation](docs/ADVANCED-INSTALLATION.md) to connect an existing catalog.

## Discover and reuse from your coding agent

Describe your task to your coding agent and ask which approved assets fit. The
coding agent interprets the request and orchestrates the tools. Agent Registry
provides discovery and approval state. SHAPE verifies selected artifact versions
and digests, then uses an activation recipe to plan which files go into the
project and where. It stages file conflicts for review and records activation
provenance. Deployment and workload validation remain explicit,
customer-authorized steps.

The same workflows are available through the CLI and TypeScript API.

### Try the bundled example

The optional sample uses eight synthetic assets to investigate quantity and
price differences on supplier invoices. It illustrates one part of
**procure-to-pay**, the process of ordering goods or services, checking receipts
and handling invoices. No licensed SAP environment is required.

Ask your coding agent:

> I need to investigate supplier invoices where quantities or prices differ
> from the purchase order or goods receipt. What reusable assets fit this
> problem? Show the relevant decisions, dependencies and limitations.

Follow up once you find a fit.

> Bring the suitable approved assets into this project. Show the exact versions
> and proposed file changes before asking me to approve.

<details>
<summary>What does the example contain?</summary>

A triage skill, SAP-shaped MCP connector, domain definitions, evaluation pack,
policy pack, steering guide, decision record and
[harness blueprint](assets/p2p/harness-blueprint-p2p-exception-resolution/README.md).

The decision record explains why the agent checks both the percentage and
the dollar amount. If a required receipt is missing, the agent asks a person
to review the invoice instead of guessing. Each customer sets its own limits
and decides who can authorize payment.

Submission and curator approval are separate steps. Installing the example
does not mean it was independently reviewed, used by another partner or proven
in production.

</details>

## One loop, two teams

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

## Frequently asked questions

<details>
<summary>Can I reuse a whole harness with SHAPE?</summary>

Yes. Select a harness blueprint to bring its starter code, configuration, and
exact versions of its approved dependencies into your project together. You can
also discover individual assets. An activation recipe specifies which files to
install and where they belong.

The receiving team configures, deploys, and validates the resulting project in
its own environment. See
[bundle limits](docs/ADVANCED-INSTALLATION.md#bound-large-artifacts-deliberately)
for larger blueprints.

</details>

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
and its rationale. Customer code, data, mappings, endpoints, credentials,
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

The optional AgentCore runtime example defaults to Moonshot AI Kimi K3
(`us.moonshotai.kimi-k3`). Its materialization command accepts an
operator-selected Bedrock model or inference profile with `--model-id`. Model
access, IAM, Region support and workload behavior must be validated for the
selection. See [native execution](docs/NATIVE-REFERENCE.md).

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
