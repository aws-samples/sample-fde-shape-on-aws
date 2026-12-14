# Security

If you discover a potential security issue, do not open a public GitHub issue.
Report it through the AWS vulnerability reporting process:

https://aws.amazon.com/security/vulnerability-reporting/

This sample uses synthetic business data. Do not add customer data, customer
credentials, proprietary schemas, customer prompts, or customer traces to this
repository or to the partner registry.

## Trust boundaries

Registry discovery and artifact delivery are separate authorization decisions.
An AWS RAM share exposes only the approved Registry discovery surface. It does
not grant the partner access to the customer account and does not grant the
customer access to the partner artifact store.

The optional cross-account artifact path trusts one customer-owned IAM role,
requires an external ID, and permits only versioned reads below the artifact
prefix. Customers that prohibit persistent cross-account access can import a
signed immutable package instead.

## Signed package controls

SHAPE verifies the expected asset reference, signing-key identifier, bundle
digest, validity window, and Ed25519 signature before extracting any file.
Extraction rejects path traversal, symbolic links, duplicate paths, digest
mismatches, and existing-file overwrite.

Operators must rotate signing keys, distribute trusted public keys out of band,
set short validity windows, and stop trusting a compromised key. Expiry limits
replay but is not a revocation service. A valid signature proves publisher
identity and package integrity; it does not prove that reusable source is safe.
Customers must still review source, scan dependencies, and run policy and
evaluation gates before activation.

## Filesystem and MCP scope

Inspection rejects symbolic links in the selected repository root and every
parent/file below it. Extraction validates all bundle destinations before
creating bundle files and rejects linked roots/parents and existing targets.
These checks assume a trusted host with one authorized writer, not an
adversarial process replacing filesystem entries concurrently.

Every repository-bearing MCP primitive and workflow enforces the same
host-owned workspace. The default is the server's working directory. Set
`SHAPE_REPOSITORY_ROOT` for another explicitly authorized workspace. The
configured AWS integration instead binds its `repositoryRoot`; an MCP request
cannot change it. Embedders use `authorizedRepositoryRoot` in
`createShapeMcpServer`. Core API and CLI callers retain explicit repository
selection.

Mutating MCP primitives require fresh form elicitation. In particular,
`shape_apply_activation` does not interpret deterministic receipt hashes as
human authorization. A declined, false or unsupported elicitation stops before
installation. The client is responsible for presenting the form to the real
operator; a test response is not proof of human identity or legal consent.
This does not replace Agent Registry's native publication approval.

## Artifact resource limits

Default retrieval is limited to 64 MiB and 60 seconds. Extraction accepts at
most 1,024 files and 48 MiB of decoded file content and checks limits before
creating output files. Artifact readers must provide bytes or an async
iterable; unbounded transform-only readers are rejected. S3 readers receive an
abort signal for cancellation.

Trusted API callers can pass `Partial<ArtifactResourceLimits>` to
`fetchExactS3Artifact` and `extractArtifactBundle`. Limits must be positive safe
integers. They are not model-selected MCP/workflow inputs. Set limits appropriate
to the reviewed assets rather than disabling them.
