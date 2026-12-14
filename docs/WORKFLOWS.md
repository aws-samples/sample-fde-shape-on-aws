# Maintained SHAPE workflows

SHAPE workflows compose existing primitives. They do not provide a second
catalog, search model, publication database or approval service. Agent Registry
remains the source of discovery, approved metadata and publication state.
The coding agent interprets the problem and chooses suitable offered assets;
SHAPE performs deterministic checks and preserves explicit approval boundaries.

The workflows live in `packages/core/src/workflows`, not in a video script.
The installed CLI and MCP server call that same API. Existing primitive
commands and tools remain available.

## Choose the right stage

| Operation              | Use it when                                                       | Actual effect                                                                                                                       |
| ---------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `resolve-selection`    | Registry has offered exact versions and a root was chosen         | Refresh approved metadata and resolve exact declared dependencies. No artifact reads or approval.                                   |
| `prepare-activation`   | The complete exact selection was approved                         | Refresh metadata, verify immutable artifact bytes, inspect the authorized baseline and calculate a dry-run plan. No application.    |
| `activate`             | The exact plan was reviewed and approved                          | Apply through the existing transactional primitive, stage conflicts and retain activation provenance. No force overwrite.           |
| `inspect-activation`   | You need the installed state and inherited rationale              | Read the actual manifest and declared installed decision-record paths. No inferred execution proof.                                 |
| `verify`               | A trusted native gate adapter is installed                        | Execute that adapter against exact activated content and retain verified proof. No client-supplied PASS.                            |
| `prepare-contribution` | Allowed partner-owned or separate synthetic reproduction is ready | Run existing promotion checks over explicit source paths and bind the candidate package. No implied customer disclosure permission. |
| `submit-contribution`  | An authorized publisher has a reviewed immutable package          | Request exact operator approval and delegate publication/submission to Agent Registry. Submission is not approval.                  |
| `review-contribution`  | An authorized reviewer needs the bound Registry record            | Check host-bound package digest and delegate record review. Supplied AWS adapter returns metadata/status, not artifact files.       |
| `approve-contribution` | The curator has reviewed the exact contribution                   | Request exact curator approval and delegate the transition to Agent Registry.                                                       |

## CLI and API

```sh
shape workflow --help
shape workflow inspect-activation inspect-request.json --json
shape workflow resolve-selection resolve-request.json \
  --adapter-module /absolute/shape/integrations/aws/configured-workflows.mjs \
  --json
```

Each operation accepts a JSON request with the corresponding exported
`WorkflowOperationInputMap` type. Unknown top-level fields, credential inputs,
authority overrides, force and execution-mode overrides are rejected. Use
`shape workflow OPERATION --help` to read its purpose and side effects.
An adapter module is trusted executable installation configuration, not an
argument that a model may supply through MCP.

```ts
import { runWorkflowOperation } from "@project-shape/core";

const resolved = await runWorkflowOperation("resolve-selection", request, {
  ports: installedRegistryAndArtifactPorts,
});
```

Direct typed APIs are also exported: `resolveSelectionWorkflow`,
`prepareActivationWorkflow`, `activateWorkflow`, `inspectActivationWorkflow`,
`executeProofWorkflow`, `prepareContributionWorkflow`,
`submitContributionWorkflow`, `reviewContributionWorkflow` and
`approveContributionWorkflow`. Publication ports are trusted callbacks:
`readPackageDigest`, `requestApproval` and `execute`. They bind the unchanged
package and exact preview before and after approval, then call the real
Registry adapter. They are not a replacement publication implementation.

The supplied AWS review adapter does not retrieve or unpack the S3 artifact.
Content review remains a separate curator step, and the supplied approval
adapter does not require a curator artifact-fetch receipt. See
[known limitations](KNOWN-LIMITATIONS.md) before treating a successful review
call as evidence of content inspection.

Registry observations and artifact source locators are private working data.
CLI/MCP discovery omits raw records. Preparation results include source
coordinates needed for subsequent exact activation; keep those results local,
out of Git and off camera. A digest is a content binding, not a grant of
permission or a cryptographic human identity credential.

## Ordinary customer coding-agent installation

No take ID, `SHAPE_ROOT`, `SHAPE_SESSION` or recording context is required.
These personal recording conventions are not part of this distribution.

Build the checkout using supported Node 22 or 24 and the pinned npm version.
Prepare a host-owned private JSON configuration with these fields:

```json
{
  "repositoryRoot": "/absolute/customer/project",
  "region": "us-west-2",
  "registryId": "YOUR_AGREED_REGISTRY_ID",
  "catalogProfile": "YOUR_CUSTOMER_PROFILE",
  "catalogReaderRoleArn": "YOUR_CUSTOMER_SCOPED_CATALOG_READER_ROLE",
  "artifactReaderRoleArn": "YOUR_AGREED_ARTIFACT_READER_ROLE",
  "artifactReaderExternalId": "YOUR_AGREED_EXTERNAL_ID",
  "artifactBucket": "YOUR_PRIVATE_ARTIFACT_BUCKET",
  "artifactPrefix": "artifacts/"
}
```

`catalogReaderRoleArn` is optional when the named profile already has the
agreed catalog read authority. Use a separate `artifactProfile` instead of
the artifact role if appropriate; do not configure both. These options do
not create IAM permissions or customer consent. Missing named profiles,
denied reads or unavailable Registry responses fail without borrowing another
profile or returning cached catalog content. Credentials are loaded in memory,
never stored in the configuration.

Add the actual built server to the coding agent's MCP configuration:

```json
{
  "mcpServers": {
    "shape": {
      "command": "/absolute/supported/node",
      "args": ["/absolute/shape/packages/mcp-server/dist/index.js"],
      "env": {
        "SHAPE_WORKFLOW_CONFIG": "/absolute/private/customer-workflows.json",
        "SHAPE_WORKFLOW_ADAPTER_MODULE": "/absolute/shape/integrations/aws/configured-workflows.mjs"
      }
    }
  }
}
```

Configure Agent Registry's own MCP connection separately under its agreed
customer reader authority. SHAPE does not replace that connection.
The default direct AWS-proxy blocks and profile setup are in
[customer setup](CUSTOMER-SETUP.md). The optional compatibility launcher below
is only needed for clients that send an unsupported optional discovery probe.
Cache the official pinned CLI distribution once before using that offline launcher:

```sh
UV_CACHE_DIR=/absolute/shape/.uv-cache \
  uvx --from mcp-proxy-for-aws-cli==1.8.0 mcp-proxy-for-aws --help
```

Add this separate server to the same coding-agent MCP configuration:

```json
{
  "agent-registry": {
    "command": "/absolute/supported/node",
    "args": ["/absolute/shape/integrations/aws/registry-proxy.mjs"],
    "env": {
      "SHAPE_REGISTRY_PROFILE": "YOUR_ALREADY_AUTHORIZED_READER_PROFILE",
      "SHAPE_REGISTRY_ID": "YOUR_AGREED_REGISTRY_ID",
      "AWS_REGION": "us-west-2",
      "AWS_CONFIG_FILE": "/absolute/private/aws-config",
      "UV_CACHE_DIR": "/absolute/shape/.uv-cache"
    }
  }
}
```

This transport creates no IAM roles, policies, profiles or catalog. It uses
the named profile only, removes ambient key and multiprofile overrides, and
returns `-32601 Method not found` for the pinned proxy's unsupported optional
`server/discover` probe. All other messages reach the actual AWS proxy unchanged.
The profile must already have the agreed Registry read authority; artifact
access remains separate. The customer workflow module installs no publisher
or curator credentials.

An AWS SDK connection check does not prove the coding agent can start this
server. Verify actual client startup and tool calls. Do not copy credentials,
weaken global policy or claim a client passed based on an SDK check alone.

Workflow tools are named `shape_workflow_OPERATION`, with hyphens changed to
underscores. Their strict schemas, stage descriptions and side-effect
annotations help the coding agent choose the correct tool. Missing trusted
service or gate adapters fail explicitly; the server does not make them up.
Preparation and activation ask for MCP form approval. Publication approval
requires the connected client's form mechanism; unsupported or declined
elicitation does not fall back to a model-written approval. The CLI requires
interactive exact-preview confirmation for publication.

Before preparing, use the existing `shape_approve_asset_selection` tool for
the complete selection. Before applying, review the full plan. The activation
workflow obtains a new server-created exact-plan approval, rather than trusting
a client-written approval boolean. The typed API is for trusted host callers
that supply the approved receipts and authority-bound adapters.

MCP primitives and workflows share the host-owned workspace restriction.
The executable defaults to its working directory; `SHAPE_REPOSITORY_ROOT`
selects another authorized root. The AWS integration binds `repositoryRoot`
from its private host configuration for both surfaces. Library embedders set
`authorizedRepositoryRoot`. Client requests cannot override this policy.

Primitive MCP mutations also obtain fresh form confirmation. Existing receipts
bind exact content but do not replace action approval. Clients that cannot
perform form elicitation fail closed; there is no automatic approval fallback.
See [Security](../SECURITY.md) for filesystem and artifact-size boundaries.

For native proof, install the existing `SHAPE_GATE_ADAPTER_MODULE`; a custom
workflow context may also provide `gateRegistry`. No native adapter is implied
by a successful installation. For partner publication, install a separate
trusted workflow module using `createAwsPublicationPorts` and reviewed package
bindings. Its publisher and curator authorities must stay separate.

## Extending the kernel

Partner implementations can replace service ports and proof gate adapters.
Native Registry assets reconstruct their SHAPE envelope from
`asset-template.json` inside the verified immutable bundle, not from a
partner-local checkout. `recipeSource` selects a recipe inside an approved
bundle. A host-installed `transformRecipe` hook may adapt that verified recipe;
the resulting recipe still passes the same schema and planning checks. An
MCP client cannot install that hook.

Keep scenario fixtures, deployment choices and video timing in reference
adapters. The paired P2P contribution example creates three synthetic
derivatives; it does not export customer commits or pretend one synthetic
regression establishes universal model-quality proof.

## Core and example boundaries

The generic MCP server uses these maintained workflows directly. Personal
recording contexts, narrow recording tools, native-job polling, private session
files and script timing are not required and are not shipped here.
See [sample usages](SAMPLE-USAGE.md) for normal outcome-led requests.
Automated test approval responses are simulated inputs; they do not validate
real human forms or authorize customer changes.
