# SHAPE on the customer side

Start with [partner/customer guided setup](INSTALLATION.md). It provisions
the customer's scoped reader role and the agreed partner sharing/trust.
For an existing customer environment, use
[advanced installation](ADVANCED-INSTALLATION.md).

The customer authorizes its own coding-agent environment to discover the
partner catalog and optionally retrieve chosen artifacts. This does not give
the partner access to customer systems. A customer-owned Registry is not required.

The [discover/activate flow](DATA-FLOWS.md#customer-discover-and-activate)
shows the sequence; [asset contents](ASSET-ANATOMY.md) explains what you receive.

## Authorize access once

Agree the partner Registry, Region, permitted artifact prefix and exact reader
role. Your administrator configures customer IAM and accepts the matching RAM
share. Artifact reads and deployment permissions are separate.
Follow [IAM and RAM setup](CROSS-ACCOUNT-ACCESS.md) before connecting MCP.

Use named profiles backed by your organization's normal SSO, workload identity
or credential provider. Do not copy the partner's credentials. Keep profiles
and role configuration in your local AWS configuration, not in this repository.

## Connect the two servers

Copy the customer MCP block printed by guided setup into your coding agent's
configuration and reload it. Start the session in the printed customer project.
The settings bind that project, not SHAPE's installation directory.
No manual package build or placeholder replacement is needed for this path.

The placeholder blocks and custom-adapter instructions remain available in
[advanced installation](ADVANCED-INSTALLATION.md).

The SHAPE block loads the ordinary customer workflow adapter. The Registry
block calls AWS's official SigV4 proxy directly. It uses the partner's endpoint
with the customer's catalog-reader profile. It is not a customer Registry proxy.
The profile already carries the agreed IAM permissions; the block grants none.

Clients differ in their MCP configuration format and approval support.
Use `--format claude` or `--format kiro` when generating the blocks. SHAPE selection and
activation require genuine human form elicitation; unsupported clients fail
instead of accepting an agent-written approval.

If a client probes an unsupported optional `server/discover` method, the retained
`integrations/aws/registry-proxy.mjs` is an optional transport-compatibility
launcher. It delegates to the same official AWS proxy and changes no catalog or
authorization logic. The direct AWS proxy above is the default example.

## Discover and reuse

Start the coding agent in your customer project and describe the outcome:

> We need to handle invoice quantity and price exceptions. Find relevant skills
> and decision records in the partner catalog. Explain why they fit and what
> needs validation.

The agent uses the Registry tools and SHAPE's maintained workflows. You review
the exact selection and installation plan before agreeing to changes. SHAPE
verifies immutable bytes, keeps provenance and stages conflicts instead of
overwriting customer files. The detailed command sequence belongs to
[the reference](COMMAND-REFERENCE.md), not your problem statement.

The ordinary customer adapter intentionally rejects partner publication
operations. A separate trusted partner integration is needed for submission and
curation.

## Adapt, validate, retain

Review the installed decisions, adapt to the customer's conditions, and record
why source changed. Revalidate the exact content using the customer's native
tooling and a trusted gate adapter. Installation is not proof; a missing native
adapter does not manufacture a passing result.

Keep `.shape` working state and raw evidence local and out of Git.
The host and installed adapters are trusted; this sample is not hostile-host
attestation or a shared multi-tenant service. Customer-specific learning returns
only through separate disclosure approval. Prefer partner-owned improvements or
a separate synthetic reproduction.

See [sample usages](SAMPLE-USAGE.md) and
[customer trust boundaries](CUSTOMER-TRUST-BOUNDARY.md).
