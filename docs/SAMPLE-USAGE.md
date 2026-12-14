# Sample usages

Use problem statements, not prescribed tool names. The coding agent chooses
tools from their descriptions. You still review exact versions, file changes
and consequential actions.

## Browse a partner portfolio

> Show our approved invoice-exception skills, connector, evaluations and decision
> records. Give me a concise table of owner, version, purpose and limitations.

Use the partner reader MCP block. Registry returns approved metadata; full
descriptors may need a follow-up get. Submission and approval require separate
control-plane authority, not that reader connection.

## Find an informed starting point

> We need to triage invoice quantity and price exceptions. Find reusable assets
> and the decisions behind them. Explain what fits our problem and what does not.

Use the customer block. Discovery calls the real partner Registry with the
customer's authorized identity. Use a synthetic problem for the initial sample.
Do not send customer-sensitive information to an external catalog or model
without approval.

## Bring the selected assets into an existing project

> Bring those reviewed assets into this project. Show exact dependencies and
> proposed file changes before asking for my approval. Preserve existing files.

Only authorize inspection paths you want read. SHAPE refreshes approved metadata,
verifies exact artifact versions and prepares a plan. Review the full plan and
approve through the client. Conflicts are staged for review, not force-overwritten.

After installation:

> Show what was actually installed and summarize its decision rationale and
> remaining validation requirements.

No native execution or publication is implied by these prompts.

## Adapt and verify

> Our conditions differ from the original decision. Record the reason for this
> source adaptation, then run the installed validation gates against this version.

Specify the actual approved change and gate inputs. A trusted validator must be
installed; the model cannot provide its own PASS. Proof binds the activation,
configuration and content it checked. Later changes require fresh validation.

The supplied P2P native reference can run on AgentCore with a customer-authorized
deployment profile. Follow [native execution](NATIVE-REFERENCE.md) separately.
Synthetic SAP-shaped data and denied invalid writes do not prove real SAP
integration or durable business writeback.

## Return permitted improvements

> Prepare this separately reproduced partner-owned improvement for review.
> Include the new decision rationale, tests, provenance and limitations.
> Do not publish it.

Candidate preparation is not customer disclosure permission. After rights and
content review, an authorized partner publisher submits it, and an authorized
curator approves it in Registry. A different pod or the same pod at another
engagement can discover it and validate again. Activation counts alone do not
establish compounding effectiveness.

## Try another domain without AWS provisioning

The [document-review example](../reference/partner-extension/workflow.mjs)
adds a custom asset, a freshness decision and a deterministic partner validator:

```sh
npm run build:shape
npm test -- tests/core/kernel-adoptability.test.ts
```

This exercises real local code with a synthetic filesystem catalog. It makes no
AWS calls and is not live Registry qualification. Extend the asset, recipe and
validator for your domain; keep source integrity, explicit approval, conflict
handling and disclosure boundaries intact.

For syntax use [command reference](COMMAND-REFERENCE.md); for a clean two-account
setup use [partner](PARTNER-SETUP.md) and [customer](CUSTOMER-SETUP.md).
