# SHAPE command reference

The CLI, TypeScript API and MCP call the same deterministic core. AWS Agent
Registry provides catalog search and record approval state. There is no
`shape search` command or SHAPE-owned catalog.

From a built checkout:

```sh
./node_modules/.bin/shape --help
./node_modules/.bin/shape workflow --help
./node_modules/.bin/shape workflow prepare-activation --help
```

You can also invoke `node packages/cli/dist/index.js`. Add the checkout's
`node_modules/.bin` to your shell path if you want to type `shape`.

## Installation and connection

| Command                                              | Purpose                                                                                                              |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `shape configure`                                    | Guided creation of a one-account or partner/customer environment, with reviewed AWS changes and both MCP connections |
| `shape configure --plan`                             | Save private deployment templates and an account/resource plan; no AWS or profile writes                             |
| `shape configure --existing`                         | Advanced binding of administrator-approved existing resources                                                        |
| `shape configure --show`                             | Reprint the bound connection without changing it                                                                     |
| `shape doctor`                                       | Read-only checks with PASS/FAIL/NOT RUN results                                                                      |
| `shape samples install invoice-exceptions --dry-run` | Preview the eight synthetic procure-to-pay starter assets                                                            |
| `shape samples install invoice-exceptions`           | Submit that exact portfolio after terminal confirmation; never auto-approve                                          |
| `shape samples review invoice-exceptions`            | Verify exact submitted content against the supplied source, then request explicit curator approval                   |

See [installation](INSTALLATION.md) for guided setup and
[advanced installation](ADVANCED-INSTALLATION.md) for administrator inputs.
These are setup helpers, not a new
Registry service or replacement catalog API.

## Review a local contribution

`shape portfolio validate PATH/portfolio.json [--expect-files PATH/files.json] [--json]`
reads a trusted, isolated draft and reports each asset's reference, digest,
bundled paths, declared state and recipe references without AWS or publication.
The optional file is a JSON array of exact, unique portfolio-relative bundle
paths, not a filter. A mismatch fails the check. See [intake](INTAKE.md)
for coverage, limitations and publisher handoff.

## Maintained workflows

Each CLI workflow accepts `REQUEST.json`, optional
`--adapter-module /absolute/trusted-module.mjs` and `--json`.
MCP names replace the CLI operation's hyphens with underscores.

| CLI: `shape workflow …` | MCP tool                              | TypeScript API                | Purpose                                                                       |
| ----------------------- | ------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------- |
| `resolve-selection`     | `shape_workflow_resolve_selection`    | `resolveSelectionWorkflow`    | Refresh a Registry-offered root and exact dependencies. No fetch or approval. |
| `prepare-activation`    | `shape_workflow_prepare_activation`   | `prepareActivationWorkflow`   | Verify artifacts and prepare a scoped installation plan. No application.      |
| `activate`              | `shape_workflow_activate`             | `activateWorkflow`            | Apply the exact approved plan and stage conflicts.                            |
| `inspect-activation`    | `shape_workflow_inspect_activation`   | `inspectActivationWorkflow`   | Read installed state and declared decision-record files.                      |
| `verify`                | `shape_workflow_verify`               | `executeProofWorkflow`        | Execute installed trusted validators and retain proof.                        |
| `prepare-contribution`  | `shape_workflow_prepare_contribution` | `prepareContributionWorkflow` | Prepare permitted reusable source for review. No publication.                 |
| `submit-contribution`   | `shape_workflow_submit_contribution`  | `submitContributionWorkflow`  | Submit through a trusted partner publisher after explicit approval.           |
| `review-contribution`   | `shape_workflow_review_contribution`  | `reviewContributionWorkflow`  | Check package binding and read Registry metadata/status through the adapter.  |
| `approve-contribution`  | `shape_workflow_approve_contribution` | `approveContributionWorkflow` | Delegate an explicitly approved curator transition to Registry.               |

```sh
shape workflow inspect-activation inspect-request.json --json
shape workflow resolve-selection resolve-request.json \
  --adapter-module /absolute/shape/integrations/aws/configured-workflows.mjs --json
```

Request contracts and adapter installation are in [WORKFLOWS.md](WORKFLOWS.md).
Unknown authority, credential and force fields are rejected. Missing adapters
fail explicitly. A command appearing in help does not mean its AWS authority or
native validator is installed.

In a configured workspace, AWS-backed workflow commands use its explicit
connection automatically. `--adapter-module` remains the advanced override.
For configured partner MCP contributions, read
`shape://connection/contributions` for the operator-bound exact package previews.

The generic AWS review adapter does not fetch or unpack arbitrary S3 bundles.
The starter-only `samples review` helper verifies the supplied sample's exact
submitted bytes and lists the corresponding source for human inspection.
It does not change generic review behavior. See [known limitations](KNOWN-LIMITATIONS.md).

## Lower-level commands

| CLI                                                 | MCP equivalent                     | Purpose                                                                            |
| --------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------- |
| `inspect REQUEST.json`                              | `shape_inspect_customer`           | Read only the explicitly authorized allowlist.                                     |
| `asset validate ASSET.json`                         | None                               | Validate an asset envelope against installed schemas.                              |
| `builder approve-selection DISCOVERY.json`          | `shape_approve_asset_selection`    | Confirm exact selected versions. CLI requires asset, actor, time and mode options. |
| `builder approve-plan SELECTION.json PLAN.json`     | `shape_approve_activation_plan`    | Bind explicit approval to an exact plan.                                           |
| `plan REQUEST.json`                                 | `shape_plan_activation`            | Calculate a dry-run plan from verified inputs.                                     |
| `apply REQUEST.json`                                | `shape_apply_activation`           | Apply a confirmed plan without overwriting customer changes.                       |
| `adapt REQUEST.json`                                | `shape_record_adaptation`          | Preserve why source changed and bind its new digest.                               |
| `recover REQUEST.json`                              | None                               | Recover an interrupted activation safely.                                          |
| `proof-verify REQUEST.json --adapter-module MODULE` | `shape_execute_verified_proof`     | Run a trusted installed gate registry. MCP tool is conditional on installation.    |
| `proof REQUEST.json`                                | `shape_record_proof`               | Record a legacy operator attestation, not verified execution.                      |
| `promote REQUEST.json`                              | `shape_prepare_promotion`          | Prepare a sanitized candidate, not publish it.                                     |
| `check-upstream REQUEST.json`                       | `shape_check_upstream`             | Compare installed versions with supplied current facts. No automatic merge.        |
| None                                                | `shape_verify_registry_candidates` | Validate Registry observations into a sanitized discovery receipt.                 |

Use `shape COMMAND --help` for the exact flags. Core exports are in
`packages/core/src/index.ts`. `runWorkflowOperation(operation, input, context)`
provides the common API dispatcher. This is a TypeScript library, not an HTTP API.

## AWS Registry operations, not SHAPE commands

The separate official Registry MCP server exposes
`search_discoverable_registry_records`, `list_discoverable_registry_records`
and `batch_get_discoverable_registry_record`. Read the actual connected schemas;
do not assume a client has loaded them or that listing includes full descriptors.

Publishing, submitting, approving, rejecting and deprecating records use Registry's
control plane. SHAPE's contribution workflows delegate to it through trusted
publisher/curator ports. The Registry discovery MCP is not a publication tool.

## Sample and infrastructure helpers

`seed:p2p` prepares the supplied portfolio and publishes/submits it to the
partner stack. `--dry-run` is local only; `--approve` is an explicit starter
shortcut requiring curator authority, not independent team review.
`build:infra` and `synth:partner` build/synthesize templates without deploying.
P2P materialization, deployment and evaluation helpers are optional reference
consumers. They are not prerequisites for the core CLI or MCP server.
