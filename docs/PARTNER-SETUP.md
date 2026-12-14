# SHAPE on the partner side

Start with [guided setup](INSTALLATION.md) to create the catalog and access
roles. Use [advanced installation](ADVANCED-INSTALLATION.md) when your
administrators already provide the resources.

The partner maintains assets, decisions and their limits. AWS Agent Registry
owns submission and approval state. SHAPE prepares safe reusable packages and
connects that catalog to customer delivery.

See the separate [publish/curate flow](DATA-FLOWS.md#partner-publish-and-curate)
and [asset contents](ASSET-ANATOMY.md) before the detailed setup steps.

## Set up the portfolio

Guided setup provisions the supplied reference stack and binds its outputs.
It verifies the chosen account, previews AWS changes and asks before execution.
Use a dedicated authorized deployment profile, not an engineer's runtime reader.

The manual deploy and cross-account instructions are in
[IAM and RAM setup](CROSS-ACCOUNT-ACCESS.md). The supplied stack uses AWS IAM
authorization and no auto-approval rules. Its initial customer share and artifact
trust are omitted unless explicitly configured.

Name an asset owner and curator. Every reusable asset needs an exact version,
immutable source digest, license, dependencies, applicability, limitations and
decision rationale. Record the alternatives and why they were rejected. Code
without this context is only a component repository.

## Publish, review, approve

Developing in GitHub is supported through a normal authorized local checkout.
The supplied publisher packages that local source and uploads it to S3 before
Registry submission. Curator approval does not package or upload the asset.

1. Prepare partner-owned source or a separately reproduced, permitted improvement.
   Keep customer identifiers, prompts, source and raw traces out.
2. Validate contracts and candidate content. SHAPE's `prepare-contribution`
   workflow prepares review material; it does not grant disclosure rights.
3. Publish immutable artifact bytes and submit metadata through the authorized
   Registry publisher. This creates actual service state, not local approval.
4. A separate authorized curator reviews source, digest, decisions, tests,
   attribution, ownership, applicability and limitations.
5. The curator approves in Registry. Other pods can now discover the approved
   record and validate its suitability for their engagement.

Step 4 is a separate operator process. The generic AWS `review-contribution`
adapter returns Registry metadata/status, not unpacked artifact files. Retrieve
the exact S3 version, verify its digest and inspect the contents before approval.
See [known limitations and the curator procedure](KNOWN-LIMITATIONS.md#kl-001-generic-curator-review-does-not-retrieve-artifact-contents).

For the supplied synthetic portfolio in a configured partner project:

```sh
shape samples install invoice-exceptions --dry-run
shape samples install invoice-exceptions
shape samples review invoice-exceptions
```

Installation uploads immutable bundles and submits them. Review verifies the
exact submitted sample content, points to source files for inspection and
requires an explicit curator reason/approval. Neither the generic review
workflow nor this sample helper replaces human judgment.

For direct automation, Registry's native control-plane commands are
`create-registry-record`, `submit-registry-record-for-approval` and
`update-registry-record-status` under `aws agent-registry-control`.
Use current `--help` and real record IDs. Do not substitute a SHAPE-local status.

## Work through a coding agent

Use the partner MCP block printed by configure. Ask:

> Show the approved invoice-exception assets, their owners, versions and decision
> rationale. Summarize their fit and known limits.

The guided partner connection binds separate publisher and curator role
profiles. The official Registry MCP remains discovery-only. For your own
contributions, bind a reviewed portfolio with advanced configure's `--portfolio`.
The placeholder [`mcp.partner.example.json`](../demo/mcp.partner.example.json)
is intentionally browse-only; unlike guided configuration, it does not install
contribution authority. See [workflow contracts](WORKFLOWS.md).

CLI publication requires interactive exact-preview approval. MCP publication
requires the connected client's human form elicitation. Missing authority,
changed bytes or declined approval stops the operation.

## Share with the customer

The partner creates a RAM share using
`AWSRAMPermissionAgentRegistryForConsumer`, not the default read-only permission
which omits MCP invocation. The customer authorizes its own reader identity and
accepts an external invitation when required. Configure artifact access separately.
Follow [the two-account sequence](CROSS-ACCOUNT-ACCESS.md).

Keep every approved record in a shared catalog suitable for that recipient.
Use separate registries for different audiences. A filter is not access control.
Changing a current approved version does not automatically provide an index of
all historic approved versions; retain immutable bundles and existing activation
snapshots. See [partner extension](PARTNER-ADOPTION.md).
