# Make SHAPE your partner's compounding kernel

SHAPE connects a partner's reusable portfolio to customer delivery. It is not a
replacement for the customer's runtime, engineering method or release pipeline.
Use the operating pattern without this code, or fork the code and extend it.
The starter is intended to be usable and changeable, not a turnkey production
platform.

Agent Toolkit can assist the team's coding-agent environment. An enterprise
Blueprint can supply a separately selected customer platform. Neither is a
SHAPE runtime dependency or a required part of this sample. Add an
integration only when it addresses a concrete delivery need.

## Start with one maintained asset

Name a portfolio owner, an asset curator and a candidate next engagement. Choose
one permitted asset that your team already knows how to validate. It can be code,
a connector, a test pack, a domain definition or a decision record. Record its
owner, exact version, immutable source digest, license, dependencies,
applicability and limitations. Record why the team chose it and which alternatives
it rejected. Do not begin by cataloging everything.

Use `assets/p2p/` for a richer procure-to-pay reference. Use
`reference/partner-extension/workflow.mjs` for a smaller, independent document-review
example with a custom `com.partner.document-rule` asset and a partner-supplied
validator. Neither example establishes a customer production outcome.

## What to keep and what to replace

| Boundary              | Keep                                                                                                            | Partner extension                                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Kernel                | Exact versions, source integrity, safe activation, adaptation provenance, verified proof and explicit promotion | Add bounded capabilities without importing scenario code into core                |
| Catalog and artifacts | Separate searchable metadata from immutable source and customer-local evidence                                  | Configure the supplied AWS Registry/artifact adapters for your organization       |
| Runtime               | Customer-owned execution and deployment decisions                                                               | Register a namespaced runtime contract; supply its materializer and gate adapters |
| Validation            | Mandatory gates, actual evidence, exact content/configuration binding                                           | Install versioned trusted validators for your domain and execution environment    |
| Reference application | A runnable example of the operating loop                                                                        | Replace the synthetic workflow, fixtures and business rules                       |
| Demo                  | Approval, replay and public-safe output                                                                         | Change the story without bypassing the kernel                                     |

SHAPE does not automatically integrate every catalog or runtime. The extension
contract is a starting seam, not evidence that an unimplemented integration works.

## First team exercise

Use the [starter walkthrough](../demo/README.md) and
[customer coding-agent setup](CUSTOMER-SETUP.md). Verify your actual client.
For an independent extension exercise, run:

```sh
npm run build:shape
npm test -- tests/core/kernel-adoptability.test.ts
```

The second command verifies a non-P2P asset's activation, approved source
adaptation, fresh validation, next-engagement reuse and synthetic promotion.
Make a copy of the document-review reference for your own bounded use case.
Change the asset metadata, activation placements and validator, not the kernel.
Keep expected results independent from the implementation under test.

## Integrate with the builder workflow

The core exports TypeScript interfaces. The CLI supports `inspect`, `plan`,
`apply`, `adapt`, `proof-verify`, `promote` and `check-upstream`. The MCP server
supports the same builder boundary. Inject a `GateRegistry` into
`createShapeMcpServer` to enable verified proof; it is not enabled with arbitrary
client-provided PASS values.

For direct CLI commands, see [command reference](COMMAND-REFERENCE.md). The independent
`tests/core/interface-processes.test.mjs` checks the CLI as a subprocess, MCP
over stdio and core APIs separately. The exported TypeScript API is a library,
not an HTTP service. Registry discovery/publication and native AWS execution
remain separate integrations.

The ordinary AWS workflow adapter binds an authorized repository, customer
catalog-reader profile and separate artifact reader. It does not expose partner
publication authority to the customer. A partner can extend the trusted adapter
pattern with its own workflow, native gates and approved data handling.
The general CLI, MCP and TypeScript contracts remain scenario-independent.

For the CLI, explicitly install a trusted local module that exports
`gateRegistry`, then invoke:

```sh
node packages/cli/dist/index.js proof-verify request.json \
  --adapter-module ./partner-gates.mjs --json
```

The module is executable code with your local permissions. Review it as part of
the partner's trusted toolchain. Requests cannot remove mandatory gates from that
registry's policy. An adapter must execute its check and return actual evidence.
Raw evidence is stored customer-local; the proof exposes permitted aliases,
outcomes and digests.

For the stdio MCP entry point, explicitly configure
`SHAPE_GATE_ADAPTER_MODULE` with the same reviewed module path. This enables the
server-installed verified-proof tool. It is executable local code, not an
MCP-client-supplied validator or a production authentication bypass.

## Adapt instead of pretending the original source is unchanged

Keep the immutable catalog source. An engagement may use separate configuration
overlays or edit its activated source. Record source edits through `recordAdaptation`
or the CLI's `adapt` command, with a rationale and approval. The record retains
the base source digest, original activation digest and adapted digest.
Pass the adaptation reference to fresh verification. A later edit invalidates
that approval's content binding and requires a new adaptation and proof.

Conflict-staged files are not ready for proof. Review the staging and customer
files before continuing; never force-overwrite customer changes. After choosing
or manually merging the customer-local files, record adaptation with explicit
`resolveStagedConflicts: true`, the decision rationale and approval. This
preserves staging and the original manifest, and binds the reviewed resolution
to fresh verification. Automatic
arbitrary upstream merging is not supplied. `check-upstream` reports changes for
review without replacing customer material.

## Return permitted learning, not customer work

See [customer-controlled access and permitted learning](CUSTOMER-TRUST-BOUNDARY.md)
for exact catalog/resource scoping and the separate disclosure-approval gate.
Customer approval for importing an asset is not approval to export learning.

Use a separate synthetic reproduction or explicitly permitted partner-owned
source. Prepare a newer candidate with the changed tests and decision rationale.
A curator reviews content, provenance, ownership, licensing, disclosure rights,
applicability and limitations. Candidate preparation is not legal permission
and does not publish into AWS Registry.

Publish only through an authorized publisher. The next engagement selects exact
versions, adapts locally and validates again. Activation counts, verified reuse,
independent adoption and comparable delivery benefit are separate facts.

## Before your first real engagement

Qualify the selected AWS Region, model, identities, artifact access and actual
runtime adapter. Test the customer's release, rollback, operating and recovery
paths. Preserve the customer data boundary. Give the retained code and runbooks
to a named operating team with the rights and access to change them.

The current activation recovery assumes a customer-local single-writer
repository. Do not use a shared writable directory as a multi-tenant service.
Local digest receipts are integrity and execution records, not a remote
cryptographic attestation against a malicious host administrator.

Namespaces such as `com.partner.document-runtime` are runtime extension
contracts, not automatic execution engines. Supply the materializer and trusted
gate implementation. The core does not import either reference application.

The local replay does not qualify native AWS deployment. The native CLI path,
fresh cloud proof, security findings and publication reviews each need their
own evidence. See the compatibility guide and [release readiness](RELEASE-READINESS.md) before using
the starter in a real environment.
