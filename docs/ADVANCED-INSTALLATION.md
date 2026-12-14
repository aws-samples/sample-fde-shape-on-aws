# Advanced installation: existing resources and overrides

Start with [the guided setup](INSTALLATION.md) to create a new environment.
Use this page when your administrators already provide the resources or your
organization needs custom deployment and runtime settings.

SHAPE maintains reuse and contribution workflows. **AWS Agent Registry owns
discovery and approval state.** Configuration prints both MCP connections:
`shape` and AWS's official `agent-registry`.

## 1. Install once

Obtain this source through your approved distribution channel and check out the
exact reviewed commit. From that clean checkout:

```sh
./install-shape.sh --source checkout --allow-runtime-install
```

For an authorized private Git source, use your own authenticated SSH URL:

```sh
./install-shape.sh --source git \
  --repository YOUR_AUTHORIZED_SSH_GIT_URL \
  --version FULL_40_CHARACTER_COMMIT \
  --allow-runtime-install
```

After the public repository is published, the corresponding channel is:

```sh
./install-shape.sh --source aws-samples \
  --version FULL_40_CHARACTER_COMMIT \
  --allow-runtime-install
```

Never put access tokens into a Git URL.

The installer:

- Reuses supported Node 22.12+ or 24, or installs checksum-pinned Node privately.
- Prepares pinned npm, locked source dependencies, CLI, MCP and matching adapters.
- Reuses `uvx` when available, otherwise installs checksum-pinned uv privately.
- Prepares AWS's official Registry proxy and Python 3.12 in an isolated cache.
- Activates the release only after command checks. Failed builds preserve the
  previous active release; rerunning the same installed commit verifies/reselects it.

It does **not** use sudo, replace global runtimes, create AWS resources, grant
permissions or edit coding-agent configuration. `--allow-runtime-install`
consents to prerequisite downloads only, not AWS writes. Without it, an
interactive install asks before those downloads.

Default location: `~/.local/share/shape`. Add its `bin` directory to your PATH
as printed at completion, or use the absolute `shape` path. `--prefix` selects
another dedicated, user-owned directory. `--managed-runtime` means SHAPE installs
its own pinned Node and uv copies rather than reusing globally installed ones.
This release builds from source internally and retains its locked build
dependencies. It is not a prebuilt executable.

Platform targets are macOS and glibc Linux on arm64/x64; native Windows and musl
are not supported by this shell installer. Qualification results and remaining
platform checks belong in [release readiness](RELEASE-READINESS.md).

## 2. Have administrators prepare access

Installation does not provision accounts or identities. Complete your existing
AWS sign-in first. A role ARN alone is not a credential.

| Responsibility         | One-time preparation                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Partner administrator  | Registry, private versioned S3, separate publisher/curator authority, approved discovery sharing and artifact-read scope       |
| Customer administrator | Approved customer identity, RAM acceptance where applicable, permitted read/assume-role policies and local credential profiles |
| Engineer               | Existing signed-in named profiles, intended project directory and approved connection settings                                 |
| Curator                | Separate approval authority and a procedure to inspect the exact submitted content before approval                             |

Use [IAM and RAM, step by step](CROSS-ACCOUNT-ACCESS.md) for both accounts.
Customer discovery uses the **partner's Registry**; it does not require a
second customer Registry. Registry metadata access and artifact access are
separate permissions.

The catalog profile must be an **existing final, authorized discovery profile**.
For RAM discovery it can be the permitted customer identity. If administrators
choose an approved partner reader role, configure that role in the existing AWS
profile first. SHAPE neither creates profiles nor grants role access.
Profiles must be available to the coding-agent process too. If your organization
uses nonstandard `AWS_CONFIG_FILE` or `AWS_SHARED_CREDENTIALS_FILE` locations,
provide the same approved paths in that client's environment; credentials are
never copied by configure.

An administrator can adapt
[`connection.example.json`](../integrations/setup/connection.example.json).
Connection files contain resource identifiers and profile names, **never access
keys or session tokens**. Transfer them through an approved channel and keep
actual account settings outside Git.

| Setting                                                                         | Meaning                                                                                                              |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `mode`, `region`, `registryId`, `registryOwnerAccount`                          | Intended account-owned catalog                                                                                       |
| `expectedAccount`, optional `expectedCatalogRoleArn`                            | Effective identity that must be observed for the catalog profile                                                     |
| `catalogProfile`                                                                | Existing named discovery profile; can also be supplied at configure time                                             |
| `capabilities`                                                                  | `["browse"]`, `["browse","submit"]` or `["browse","curate"]`; requests no additional IAM permissions                 |
| `artifactBucket`, `artifactPrefix`                                              | Approved private bundle scope; prefix starts with `artifacts/`                                                       |
| `artifactProfile` **or** `artifactReaderRoleArn` and `artifactReaderExternalId` | Optional separate artifact-read authority; required for activation when catalog credentials alone lack bundle access |
| `publisherProfile`, optional `publisherRoleArn`                                 | Partner submission authority only                                                                                    |
| `curatorProfile`, optional `curatorRoleArn`                                     | Partner review/approval authority only                                                                               |
| `portfolioPath` **or** `starterPortfolio: "p2p"`                                | Explicit partner contribution binding; no arbitrary request-chosen source paths                                      |
| Optional `artifactLimits`                                                       | Positive finite operator-selected limits for packaging, retrieval and activation; see below                          |

`repositoryRoot` is bound to the canonical project directory during configure.
Customer connections accept browse only and reject publisher, curator and
contribution bindings. Publisher and curator must be different effective
authorities, even when profiles have different names.

### Bound large artifacts deliberately

Defaults are 64 MiB serialized artifact bytes, 48 MiB decoded bundle bytes,
1,024 files, 8,192 directory entries and a 60-second network read deadline.
Packaging checks sizes before reading, then counts actual bytes read so a
growing file cannot bypass the limit. Directory entries, including empty
directories, are counted. Links and nonregular files are rejected.

For a larger reviewed harness blueprint, an administrator can add a partial
`artifactLimits` object to the approved connection JSON:

```json
{
  "artifactLimits": {
    "maxArtifactBytes": 134217728,
    "maxBundleBytes": 100663296,
    "maxFiles": 2048,
    "maxEntries": 16384,
    "readTimeoutMs": 120000
  }
}
```

These are host settings, not model-selected tool arguments. CLI/MCP workflow
requests cannot raise them. All values must be positive safe integers;
unknown keys and unlimited values are rejected. Raise limits only after
reviewing host memory and disk capacity; the JSON/base64 bundle format still
uses memory proportional to the configured ceilings. This is not streaming
large-repository support. The read deadline applies to network retrieval, not
the total local packaging operation.

## 3. Configure from the intended project

Partner engineer:

```sh
cd /path/to/partner-assets
shape configure --mode partner \
  --existing --connection-file /private/partner-connection.json \
  --profile partner-catalog-reader \
  --format kiro
```

Customer-side engineer:

```sh
cd /path/to/customer-project
shape configure --mode customer \
  --existing --connection-file /private/customer-connection.json \
  --profile customer-catalog-reader \
  --format claude
```

With `--existing` and no `--connection-file`, the command asks for that file and your
profile. The approved file specifies requested capabilities; use
`--publisher-profile` or `--curator-profile` only for separately authorized
partner operations. Use `--portfolio relative/path/to/portfolio.json` for your
own portfolio inside the partner workspace.

For an existing reference partner stack, read-only import is also available:

```sh
shape configure --mode partner --stack PARTNER_STACK_NAME \
  --region AWS_REGION --profile partner-catalog-reader
```

Add explicit capabilities and their authorized profiles if contributing or
curating. Importing stack outputs does not prove you can assume those roles;
configure checks the effective identities.

Configure verifies the expected identity and an actual read through the official
Registry MCP, previews the binding, then asks before saving. Expired credentials,
wrong accounts or denied Registry reads stop configuration without saving it.
It does not silently use another identity.

Private settings are saved under `~/.config/shape/connections/` (or your
`XDG_CONFIG_HOME`), with owned 0700 directories and 0600 files, outside the
project. Replacing an existing binding requires `--replace` and confirmation.
Automation can use `--confirm` for **local settings only**; this is not a
publication approval.

Copy the two generated MCP entries into the intended client's configuration,
preserving other servers, and reload it. `--format mcp`, `kiro` and `claude`
print JSON; Claude includes `type: "stdio"`. Kiro agent configuration uses the
`mcpServers` entries within its own enclosing agent document.

```sh
shape configure --show --format claude
shape doctor
```

These commands resolve only the exact configured workspace. If both modes are
bound there, select `--connection GENERATED_CONNECTION_NAME` explicitly.
Launching either generated MCP entry uses explicit, pinned executable and
connection paths.

Doctor reports **PASS, FAIL or NOT RUN**. It checks local prerequisites, named
identities and official Registry discovery without publishing. It does not
claim exact artifact retrieval, coding-agent consent, curator content review
or native execution before those have actually happened.

## 4. Use your coding agent

Open it in the configured project and verify both MCP connections are running.
The client must support genuine MCP human form elicitation for protected SHAPE
operations. Do not treat a model's “approved” response as human consent.

> We need to handle invoice quantity and price exceptions. Show relevant
> reusable skills and decision records from our partner catalog. Explain
> why they fit and their limitations.

Then:

> Bring the suitable reviewed assets into this project. Show the exact versions
> and file changes before I approve anything.

The agent discovers through AWS Registry and uses existing SHAPE workflows for
selection, verified retrieval and conflict-safe activation. No prompt needs to
name tools in sequence. Approve exact versions and the installation plan only
after reviewing them.

Installation is not validation. Configure trusted native gates separately
before claiming execution proof. Advanced hosts can explicitly install
`SHAPE_GATE_ADAPTER_MODULE`; unsupported or missing validators fail closed.
See [workflow contracts](WORKFLOWS.md) and [sample usages](SAMPLE-USAGE.md).

## 5. Optional: submit starter assets

Skip this step when using your own catalog. It runs in a partner workspace with
submit authority, not in the customer account.

<details>
<summary>What is procure-to-pay, and what do these eight assets demonstrate?</summary>

Procure-to-pay covers ordering goods or services through paying the supplier.
This example handles one part: investigating invoice quantity/price differences
against purchase orders and goods receipts, often called a three-way match.
For example, an order requests 100 units, the receipt records 90 and the invoice
bills for 100. The assistant gathers evidence and recommends investigation; it
does not authorize payment.

| Separate catalog asset          | Purpose                                                                                               |
| ------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Invoice-exception skill         | Evidence gathering, classification and escalation                                                     |
| Three-way-match decision record | Why both percentage and absolute tolerance checks matter, rejected alternatives and review conditions |
| SAP-shaped MCP connector        | Synthetic record reads and one controlled note-writing example; no live SAP connection                |
| Domain pack                     | Invoice, supplier, order, receipt and tolerance definitions/relationships                             |
| Evaluation pack                 | Synthetic scenarios and evaluator starting points                                                     |
| Policy pack                     | Reference read/write authorization rules; customer enforcement must be integrated                     |
| Delivery guide and steering     | Adaptation, validation and permitted reuse guidance                                                   |
| Harness blueprint               | Source template binding the other assets, not a deployed application                                  |

Declared versions/dependencies show how the separate building blocks fit.
Decision context travels with them so another pod can assess fit. Sample
submission does not deploy, validate a customer workload or approve an invoice.

</details>

First configure a partner submit connection with `--starter-portfolio p2p`.
Then:

```sh
shape samples install p2p --dry-run
shape samples install p2p
```

The second command checks the connection, displays exact versions, digests and
targets, and requires typing `APPROVE` in a terminal. It publishes private
versioned S3 bundles and delegates submission to Registry. **New records remain
PENDING_APPROVAL.** There is no publication `--yes` and no automatic curator
approval.

Retries reuse matching immutable bundles and existing records, retaining actual
Registry state (including an already-approved record). Changed bytes at the
same immutable target fail rather than overwrite it. A partial failure reports
completed assets; it does not pretend to roll back both services.

The curator uses a separate `browse,curate` connection with
`--starter-portfolio p2p`. In the coding agent:

> Review the submitted starter assets against the exact bound packages.
> Show their Registry status and decisions. Do not approve them yet.

The configured MCP resource `shape://connection/contributions` exposes bound
package previews for the existing contribution workflows. The official discovery
MCP is not a pending-review queue. Review commands check record/package binding;
**content inspection remains a separate curator step**. Read the exact local
release sources and, where required, independently retrieve the pinned S3
object. See [curator procedure](KNOWN-LIMITATIONS.md).

After content review, give a specific review reason and approve only the exact
submission via the existing protected approval workflow. Registry owns the
resulting approved status and consumer discoverability.

## Troubleshooting and ongoing use

- Sign in again when the named profile expires; then rerun `shape doctor`.
- Wrong account or role: obtain corrected approved settings, do not switch to
  broader credentials to bypass the check.
- Registry fails but SHAPE starts: test the official entry's generated command
  directly; inspect client startup logs without publishing credentials.
- An unsupported consent form must stop the protected action. Test the actual
  coding agent before recording or production use.
- A failed installer retains private stage logs under its installation prefix.
  Inspect a stale `.install-lock` only after confirming no install is running.
- Updates use another exact reviewed commit. Existing private project bindings
  remain separate; reprint MCP blocks with `shape configure --show` after an
  update if you want the client to use the new release.
- Source build/manual extension remains supported through the existing
  [partner](PARTNER-SETUP.md), [customer](CUSTOMER-SETUP.md) and
  [command](COMMAND-REFERENCE.md) references.

Functional tests are not security clearance. Installer/configuration changes
must be included in the final candidate's code analysis and threat-model review
before public release.
