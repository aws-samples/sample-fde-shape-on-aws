# Known limitations

This version supports GitHub-backed development and S3-delivered assets.
The two enhancements below are deferred for consideration after the first
AWS Samples release. They are not implemented or promised for this version.
Documenting a limitation does not accept a security risk or clear publication
reviews.

## Supported today: GitHub development, S3 delivery

A partner can maintain code, decision records and tests in GitHub. The builder
uses normal authorized Git tools to obtain a local checkout and prepares the
selected reusable asset with SHAPE. The publisher uploads the bundle to private,
versioned S3, then submits its metadata to Agent Registry.

The current order is:

`Local source -> package and upload to S3 -> Registry submission -> curator review -> Registry approval -> customer discovery and activation`

Registry records bind the S3 object version and SHA-256 digest. The customer
workflow retrieves and verifies that bundle, prepares a scoped installation
plan and requires approval before activation. GitHub can be the development
source without being the artifact delivery service.

GitHub access is supplied by the operator's environment, not by SHAPE or a
Registry share. A local checkout alone is not evidence that the uploaded bundle
matches the source or is safe to execute.

## KL-001: Generic curator review does not retrieve artifact contents

**Status:** Known limitation; integrated artifact-content review is deferred.

The generic `review-contribution` workflow checks the host-bound package digest
and delegates to its installed review adapter. The supplied AWS adapter reads
the Registry record, checks its status and optionally compares expected record
metadata. It does not download, digest-verify, unpack or present the S3 bundle
for content review.

The supplied approval adapter delegates the status transition to Registry.
It does not require a receipt showing that the curator fetched and verified
the S3 artifact. A successful review call or `APPROVED` status is therefore
not proof of artifact-content review.

### Curator procedure for this version

1. Use authorized Registry console or control-plane access to identify the
   pending record and its exact S3 object version and expected digest. The
   discovery MCP is not a pending-review queue.
2. Retrieve that exact object version using separately authorized artifact
   access. Verify its digest and safely unpack it before inspecting its files.
   Existing library helpers are `fetchExactS3Artifact` and
   `extractArtifactBundle`; they are not a standalone curator CLI operation.
3. Review the source, decision rationale, tests, license, disclosure rights,
   applicability and limitations. Retain the review outcome in the partner's
   review system. Do not execute retrieved code merely to inspect it.
4. Approve the exact reviewed record using authorized Registry controls or the
   configured SHAPE approval workflow. Record the actual review basis.

The reference stack grants its curator role Registry review/approval and
artifact read permissions. An equivalent installation must configure its own
authority; a generic MCP block grants none.

The narrower [P2P evaluation-promotion approval helper](../scripts/approve-p2p-evaluation-promotion.mjs)
does fetch the exact S3 version and compare its digest and bytes with the
prepared package before approving that specific promotion. It is not a generic
curator artifact-review workflow or proof of independent human review.

**Recording boundary:** Show actual submission and Registry approval, but
describe content review as a separate operator step. Do not describe the
generic review command as inspecting S3 source files.

**Deferred follow-up:** Connect pending-record retrieval, bounded artifact
fetching, verification and safe extraction to the existing review workflow,
and bind subsequent approval to the reviewed content. Human judgment and
Registry approval remain separate responsibilities.

## KL-002: Direct GitHub artifact delivery is not integrated

**Status:** Known limitation; direct GitHub delivery is deferred.

The supplied Registry serialization and activation adapter require an exact
S3 artifact reference. A GitHub repository or file URL cannot replace that
reference in the current end-to-end preparation workflow. SHAPE does not
provide GitHub authentication, cloning or a verified-local-artifact handoff.

A coding agent can use its own authorized Git tools independently. That
retrieval is not itself SHAPE verification or activation. No new GitHub
transport is needed to use the supported GitHub-development/S3-delivery route.

**Deferred follow-up:** Consider a commit-pinned GitHub bundle retrieved by the
coding agent and verified by SHAPE through the existing preparation workflow.
This is a design direction, not a current capability.

## Implementation and service references

- [Current AWS publication and review adapters](../integrations/aws/workflow-ports.mjs)
- [Generic contribution workflow](../packages/core/src/workflows/publication.ts)
- [S3-only Registry serialization](../packages/core/src/registry/serialization.ts)
- [Maintained workflow and approval contracts](WORKFLOWS.md)
- [GitHub repository cloning](https://docs.github.com/en/repositories/creating-and-managing-repositories/cloning-a-repository)
- [AWS Registry discovery MCP and metadata validation](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/registry-mcp-endpoint.html)
