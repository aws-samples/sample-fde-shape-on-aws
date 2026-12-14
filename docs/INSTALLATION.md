# Get started with SHAPE

> This is sample code, for non-production usage. You should work with your security and legal teams to meet your organizational security, regulatory and compliance requirements before deployment.

Install SHAPE, let guided setup create the AWS resources, then connect your
coding agent. You do not need to build packages or assemble connection JSON.

## 1. Install

From a clean checkout of this repository:

```sh
./install-shape.sh
~/.local/share/shape/bin/shape configure
```

The installer prepares the local software it needs and asks before downloading
missing prerequisites. It does not require sudo or replace your global Node or
Python installation. It prints the executable location when finished.
For the shorter `shape` command, add the printed `bin` directory to your PATH.

You need an AWS account, a signed-in AWS profile and permission to deploy the
resources below. Use a sandbox account for your first evaluation. If your
organization requires an administrator to deploy, use the deployment-plan
option below instead of requesting permanent access keys.

## 2. Choose your setup

The wizard offers:

| Path                   | Use it for                                                   | What you provide                                                                       |
| ---------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| One-account evaluation | Try the complete asset lifecycle before involving a customer | One AWS deployment profile, Region and environment name                                |
| Partner/customer setup | A realistic customer consuming a partner-owned catalog       | Partner and customer deployment profiles, Region and environment name                  |
| Existing catalog       | Connect resources already prepared by your organization      | Administrator-approved settings; see [advanced installation](ADVANCED-INSTALLATION.md) |

One-account evaluation uses real Registry, S3 and separate reader, publisher and
curator roles. It does **not** demonstrate cross-account isolation.

For the realistic two-account path, choose partner/customer setup. SHAPE deploys
the partner catalog, creates the customer reader role, configures the narrow
partner share and artifact trust, then asks before accepting that share in the
customer account. The customer does not need its own Registry.

The wizard asks for:

```text
Partner deployment AWS profile
Customer deployment AWS profile       # two-account setup only
AWS Region
Environment name                     # for example: team-starter
Install the invoice-exception example assets?
```

Account IDs, bucket names, role ARNs and Registry IDs come from AWS automatically.
The default customer project is a separate `shape-customer` subdirectory.
Use `--customer-workspace /path/to/project` for an existing customer project.

### What setup creates

The supplied reference templates create Agent Registry, private encrypted
versioned S3 storage, separate access roles, KMS, audit logs and reporting
resources. Cross-account setup also creates the customer access role and
partner RAM share. Deployment profiles are not the runtime MCP identities.

Before AWS changes, SHAPE shows the accounts and resources, explains charge
categories, and asks for approval. It also shows each CloudFormation change set
before executing it. It never silently takes ownership of an existing stack,
executes resource removals/replacements, or deletes old trails to bypass a quota.
AWS usage can incur charges.

Setup checks that the partner account has a free CloudTrail trail slot, including
trails whose home Region is elsewhere, before preparing a new deployment.
If the quota is already full, an administrator must review existing trails first.
Setup never deletes them automatically.

Setup separately asks before adding named role profiles to your local AWS
configuration. Existing sections are preserved and a private backup is created.
Access keys and session tokens are not written by setup. Coding-agent
configuration is not edited automatically.

## 3. Connect your coding agent

At completion, setup prints the partner and customer project directories and
the locations of two ready-to-copy MCP configuration files.

Copy the appropriate file's MCP entries into your coding agent's configuration
and reload it. Both servers should connect:

- `shape`: verified selection, activation and contribution workflows.
- `agent-registry`: AWS's official catalog discovery MCP.

Start the partner session in the printed partner directory and the customer
session in the printed customer directory. These are separate, explicit
connections, even in a one-account evaluation.

In the customer session, ask:

> Find skills and decision records for invoice quantity and price exceptions.
> Explain why they fit and what I should validate before reuse.

Then:

> Bring the suitable approved assets into this project. Show the exact versions
> and file changes before asking me to approve.

The coding agent must support MCP human approval forms for protected operations.
Discovery does not prove approval, activation or successful workload execution.
Missing native validation must not be presented as a passing test.

## Optional: try the example catalog

The wizard offers eight synthetic assets for investigating invoice quantity
and price differences against purchase orders and goods receipts. This is one
part of the procure-to-pay process. No live SAP system is required.

<details>
<summary>What is installed?</summary>

A triage skill, a decision record explaining matching tolerances, a SAP-shaped
MCP connector, domain definitions, evaluations, policy, steering guidance and a
harness blueprint. They are separate assets with versions and dependencies.
The decision record preserves why a choice was made and when to reconsider it.

The example recommends investigation. It does not authorize invoice payments
or provide customer-specific accounting rules.

</details>

Submission and approval remain separate. Setup first submits the exact bundles,
then offers curator review. It verifies the submitted S3 versions against local
sample bytes, lists the source directories for inspection, asks for your review
reason and requests explicit approval using the curator role. Declining leaves
the records in their actual Registry state. One operator switching roles is not
independent team review.

To run these steps later, from the configured partner project:

```sh
shape samples install invoice-exceptions
shape samples review invoice-exceptions
```

Pending records become discoverable only after approval. With no samples, use
the partner workflows to submit and review your own assets.

## Reuse or resume the setup

Rerun configure with the same environment name, accounts and profiles. Setup
checks ownership and reuses completed deployment stages. Existing connection
bindings from that environment are verified before replacement. A failed or
declined step does not trigger deletion of resources or already-submitted assets.

For a repeatable cross-account deployment:

```sh
shape configure --deployment cross-account --environment team-starter \
  --partner-profile partner-admin --customer-profile customer-admin \
  --region us-west-2 --customer-workspace /path/to/customer-project
```

Add `--plan` to save a private deployment plan and templates without AWS or
profile writes. An administrator can review the plan and run the same setup
with appropriately authorized profiles. Different administrators can instead
follow the [account-by-account IAM/RAM guide](CROSS-ACCOUNT-ACCESS.md).

If credentials expire, renew those named profiles and rerun. If a stack rolls
back, inspect its CloudFormation events and recover it through your administrator;
setup will not delete it automatically. If IAM, SCPs or permission boundaries
deny deployment, the installer cannot override them.

From either configured project:

```sh
shape doctor
shape configure --show
```

Doctor performs read-only checks and distinguishes failures from checks not run.

## Cleanup and next steps

Review the exact stack names, environment tags and CloudFormation resources
before deleting a test deployment. Remove only resources owned by that
environment. The reference stacks retain S3 buckets and KMS keys on deletion;
retained storage can continue to incur charges. Inspect retained versions and
evidence before authorizing their deletion. Do not empty shared buckets or
remove an organization's existing audit trail.

For organization-specific settings, supported platforms and runtime overrides,
use [advanced installation](ADVANCED-INSTALLATION.md). See the
[command reference](COMMAND-REFERENCE.md), [architecture](AWS-ARCHITECTURE.md)
and [release readiness](RELEASE-READINESS.md) for implementation details and
the scope of qualification.
