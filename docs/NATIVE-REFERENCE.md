# Native AWS reference qualification

The local reference and native AWS path are separate execution contexts. A local
build is not a deployed workload or fresh AWS proof. Existing September runbooks
and v1 attestations are historical; do not replay their obsolete v0 commands.

## Start with an owned project

Use the repository's installed `node_modules/.bin/agentcore`, not an ambient CLI.
The locked version is 1.0.3. `npm run smoke:agentcore-build` packages fresh
reference projects without deploying resources.

For an actual engagement, discover and approve the selected Registry records,
fetch verified immutable artifacts, and activate into the customer's repository
first. During preparation, supply `--native-tool-catalog --plan-only` along with
the discovery and selection approval receipts. This derives a distinct `.native`
activation recipe that copies `registry/tools.json` from the exact selected MCP
bundle. It does not mutate the original published blueprint. Review and approve
the resulting plan before activation; existing catalogs are staged for review.
Create a separate empty native project beneath an operator-chosen delivery directory:

Use [customer-controlled access](CUSTOMER-TRUST-BOUNDARY.md) to configure the
recipient-safe catalog and separately authorized artifact reader. The discovery
role is not a deployment role. Supply a distinct customer-authorized deployment
profile; do not expand the discovery role to make native deployment work.

```sh
npm run create:p2p-agentcore -- \
  --customer-repository="<customer-repository>" \
  --project-directory="delivery/ShapeP2P" \
  --project-name=ShapeP2P
```

The wrapper creates an official version-2 scaffold in a temporary directory,
then copies it exclusively into the absent destination. This avoids the CLI's
refusal to create inside an activated legacy project. It makes no AWS calls and
does not migrate or overwrite the existing customer project.

The native materializer expects that version-2 scaffold. It does not relabel or
overwrite an existing customer project's format. For v0 migration, commit the
customer project and follow the pinned CLI's official migration prerequisites
and review its resulting diff.

Return to the SHAPE checkout for its npm commands. Materialize with
`npm run materialize:p2p-agentcore`. Set `--customer-repository`,
`--project-directory` and the selected `--model-id`. Names are configurable through
`--project-name`, `--harness-name`, `--gateway-name`, `--evaluator-name`,
`--policy-name` and `--target-name`; use the same names in subsequent operations.
Model access, Region availability, IAM and quotas still require account checks.
The CLI's physical Harness name is `<project-name>_<harness-name>`; its combined
length must not exceed 40 characters. SHAPE checks this before materialization.
When renaming, supply the intended `--harness-name` to the scaffold wrapper too;
the empty scaffold does not create a Harness, but validates its planned name.
For the scaffold above, the customer-relative project directory is `delivery/ShapeP2P`.

## Deployment and skill binding remain explicit

Review the native build and deployment plan with the customer operator before
deployment. The bootstrap Gateway uses AWS IAM. After it exists:

1. Stage the selected skill with `stage:p2p-harness-skill`, supplying the customer
   bucket, Region, exact `--asset-ref`/`--plan-id`, project root and Harness name.
   The script requires versioning and all four S3 public-access blocks before
   uploading and does not overwrite a different content-addressed object.
2. Use `bind:p2p-agentcore-gateway` with the exact deployed ARN. It adds a native
   AWS IAM Gateway tool and exact-ARN, ENFORCE Cedar policies. Policy names are
   project-scoped because service policy names are account-wide, not
   engine-local; do not reuse another project's policy names.
3. Review the resulting YAML and infrastructure diff. Deploy through the native
   CLI and validate the actual deployed state, not just generated metadata.

The current CLI stores a stack pointer rather than all resource entries in
`deployed-state.json`. SHAPE resolves exact named exports from the completed live
CloudFormation stack and checks its project, account and Region. It does not
hand-fill the CLI cache. Legacy resource-cache reads remain diagnostic; the live
adapter still requires fresh service-configuration reads and new execution.
It checks both policies' active enforcement and their exact selected statements,
not just the presence of a policy-engine ARN.

### Human-approved note requests

The Gateway and its Lambda are read-only. Their write policy is an explicit
forbid, and the Lambda has no mutation implementation. A model-supplied
`approved` field or `SYN-APPROVAL-*` string is never consent.

The native Harness instead declares `request_invoice_note`, an AgentCore inline
function. AgentCore pauses at that request and the trusted customer-side client
continues the same session with a tool result. The client waits for the complete
successful native `tool_use` boundary before doing anything; a partial streamed
request or a stopped/failed hook is not authorization.

From the SHAPE checkout, with an activated MCP source and a deployed matching
Harness, first install the activated connector's declared dependencies in that
customer-owned directory. Review and retain its resulting lockfile as part of
the customer project; the SHAPE checkout's dependency installation does not
automatically supply dependencies to an unrelated customer directory.

```sh
npm install --prefix "<customer-repository>/integrations/sap-odata-p2p" --ignore-scripts
node scripts/invoke-p2p-with-approval.mjs \
  --harness-arn="<customer-harness-arn>" \
  --profile="<customer-execution-profile>" \
  --region="<aws-region>" \
  --mcp-source="<customer-repository>/integrations/sap-odata-p2p/server.ts" \
  --prompt-file="<customer-local-prompt.txt>"
```

This is an interactive reference client, not a new approval service. The
customer-side MCP server requests a native MCP form containing the exact
action, resource and note. In this terminal client, a human must type `APPROVE`
within 60 seconds. Missing form support, decline, cancellation, malformed
requests and late or changed previews deny the write. The server generates a
receipt only after consent. Coding-agent clients can use that same MCP server
directly if they support human form elicitation. An automated accepting test
client establishes protocol behavior, not genuine human consent.

The client verifies the note through the **same MCP connection** that performed
the write. These sample records are synthetic and stored only in that process's
memory. The Gateway Lambda has its own independent read-only fixture: querying
it cannot verify a note written in the local MCP process. Neither path proves
durable SAP persistence. A real customer connector must bind reads and writes
to the same authenticated backend and retain customer-owned audit evidence.
AgentCore's resumed inline tool result is client-reported, not a service
attestation that a human approved or that an external write occurred.

The native trajectory evaluator currently qualifies the read-only Gateway
path; it fails Gateway write attempts. The separate evaluation-pack trajectory
can check the shape/order of a write request, but explicitly reports
`humanApprovalVerified: false`. Neither evaluation infers human approval from
a tool name, receipt format or model output.

The native Registry adapter is a current-approved-version index for each stable
asset name, not an append-only historical-version catalog. Updating a record's
`recordVersion` does not supply a historical-version query API. Retain the prior
immutable artifact versions and activation/proof snapshots; existing pinned
engagements do not silently move to a newer source. A partner that needs
rediscovery of every older approved version should add a version index through
the catalog extension seam, not assume the native index provides that feature.

Unchanged pre-deployment materialization can be replayed. A customized project
configuration or Harness is rejected rather than overwritten; continue with
explicit reviewed edits. The materializer reads the activated tool catalog,
not a silent fallback to the starter's original version.

Unrelated tools and skills are preserved. The reference does not supply
arbitrary automatic merging, tenant isolation, enterprise operations or
unrestricted SAP writeback. Cloud cleanup requires an explicit inventory of
run-owned resources; local demo cleanup cannot delete them.

## Fresh live proof

`run:p2p-live-proof` is a native execution diagnostic, not by itself an activation
attestation. It uses current `invoke --prompt`, the AWS Evaluate API and
Gateway JSON-RPC commands. It requires matching session/evaluator results and
the invalid-approval policy denial. Supply `--expected-result-file` with a reviewed
case oracle. The final answer must satisfy the selected skill's classification,
disposition, escalation and evidence contract, and match that case's expected
classification/disposition/escalation. A completed invocation with an incorrect
business result cannot pass. This check covers the reviewed case, not every
case in the evaluation pack. A brief presentation preamble followed by one final
JSON report, optionally fenced, is accepted; values are never normalized into passing enums.
Multiple reports, trailing prose, earlier commentary and tool-result JSON are
not substitutes for the final report.

The pinned CLI's evaluation query filters `attributes.session.id`; native
helper-argument logs use `attributes.sessionId`. The installed live adapter
therefore queries actual CloudWatch records using both keys, with an exact
runtime service name, fresh session ID, authenticated account/Region and bounded
invocation window and parses literal JSON attribute keys explicitly. The
evaluation path delivers normalized spans rather than the argument-bearing
logs. The adapter therefore joins observed arguments onto the corresponding
real spans using both trace ID and tool-call ID, retaining the original records
and correlation digests as private evidence. It never invents spans, guesses
matches by ordering, rewrites existing conflicting arguments or overrides the
backend result. Missing spans, mixed sessions, truncated queries and
oversized input fail closed. Backend FAIL is never rewritten into PASS.
Use a customer-authorized execution identity with the required invocation,
evaluation and scoped CloudWatch query access; do not broaden the catalog's
read-only consumer role. Raw telemetry remains customer-local.

For activation-bound v2 proof, use `verify:p2p-live-activation` with a
customer-local JSON request:

```json
{
  "proof": {
    "repoRoot": "<customer-repository>",
    "assetRef": "<exact-evaluation-asset-ref>",
    "planId": "<approved-activation-plan-id>",
    "runId": "native-check-001",
    "podAlias": "pod-alpha",
    "engagementRef": "eng-demonstrationa",
    "overlayPaths": ["<configuration-used-by-this-run>"]
  },
  "nativeAdapter": {
    "customerRepository": "<customer-repository>",
    "projectRoot": "<native-project-root>",
    "profile": "<customer-profile>",
    "region": "<qualified-region>",
    "projectName": "<project-name>",
    "harnessName": "<harness-name>",
    "gatewayName": "<gateway-name>",
    "evaluatorName": "<evaluator-name>",
    "policyName": "<policy-name>",
    "targetName": "<target-name>",
    "writeTool": "<target-name>___odata_execute_approved_action",
    "promptFile": "<customer-local-synthetic-prompt>",
    "expectedResultFile": "<customer-local-reviewed-expected-result>",
    "materializationSummary": "<customer-local-materialization-record>",
    "skillStageSummary": "<customer-local-skill-stage-record>",
    "policyBindingSummary": "<customer-local-policy-binding-record>",
    "runtimeOverlay": "reference/p2p/runtime-overlay",
    "selectedAssetRefs": [
      "<exact-skill-ref>",
      "<exact-mcp-ref>",
      "<exact-evaluation-ref>"
    ]
  }
}
```

The installed adapter first verifies the selected activation/runtime binding,
then executes a new native invocation, trace-backed evaluation and policy
negative control. Actual evidence stays customer-local. Retained PASS summaries
are not accepted as fresh gate execution. This operation assumes the trusted
local toolchain, not hostile-host cryptographic attestation.

The live adapter requires a fresh control-plane read before invocation: deployed
Harness version/model/skill/tool bindings, Gateway AWS IAM and ENFORCE policy,
and the actual code-based evaluator must agree with the selected native state.
Proof also binds the native YAML, project configuration, policy files and
customer-local prompt and expected-result file; callers cannot silently omit
them from the overlay. The oracle is used by the verifier, not sent to the agent.
Installed v2 proofs always create a new session. Raw command responses, including
failed attempts, are retained only under the native project's
`.shape/private/native-proof-diagnostics/` with private file permissions.
Do not record or publish that directory; sanitized PASS summaries are separate.

The live prompts and independently reviewed synthetic case oracles are under
`reference/p2p/demo/invocations/SYN-INVOICE-010.*` and `SYN-INVOICE-011.*`.
Copy both files into the customer project before proof. These prompts require
actual Gateway reads, not quantities supplied by the prompt. The helper-tool
evaluator permits selected skill reads and one constrained tolerance calculation
per shell call; general shell scripts, missing helper arguments and unknown tools
fail closed. This is an evaluation gate, not a substitute for runtime sandbox
and tool permissions.

The supplied SAP-shaped Lambda is an in-memory synthetic fixture, not a
production SAP connector. Any fixture notes are not durable across cold starts.
The qualified native cases exercise read-only decisions and invalid-write
denial; they do not establish durable successful writes or a real human-approval
authority. A partner adopting the kernel must supply its connector, durable
write/idempotency behavior and authenticated approval mechanism, then qualify
those paths. These are explicit extension boundaries, not demo-only restrictions
on the catalog, activation, provenance or validation kernel.

Do not hand-edit `deploymentExecuted` into proof. Materialization, skill staging
and policy-binding records describe preparation, not successful deployment.
The binding verifier checks native configuration and the native deployed state
instead. The live adapter then exercises the actual named resources. Its scope
is the selected workflow, not exhaustive production or deployment-package
attestation; review native build/deployment provenance separately.
