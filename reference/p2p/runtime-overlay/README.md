# P2P AgentCore runtime overlay

This overlay is copied into a native AgentCore project after SHAPE has fetched
and activated the selected partner assets in the customer repository.

It adds only customer-side adapters:

- a Python Lambda transport over the selected SAP-shaped MCP contract and
  fixture; the selected TypeScript source remains editable in the same project;
- a managed AgentCore code evaluator over the selected evaluation intent;
- AgentCore Gateway permits for reads and an explicit write forbid; ENFORCE
  supplies default deny for every nonmatching call;
- a Harness that defaults to Kimi K3, accepts an operator-selected Bedrock
  model or inference profile, and binds the selected skill through a verified,
  private customer-owned S3 prefix.

The Gateway ARN is not committed. Native writers use the pinned CLI 1.0.3's
version-2 project format and `harness.yaml`. After the bootstrap deployment, the
operator reviews the exact Gateway ARN and runs:

```bash
npm run bind:p2p-agentcore-gateway -- \
  --project-root=<customer-local-project> \
  --gateway-arn=<exact-deployed-gateway-arn>
```

The binder installs the service-native Gateway tool with AWS IAM outbound
authentication and exact-ARN Cedar policies. The operator reviews YAML, policy
and infrastructure changes before the second native deployment. Use
`docs/NATIVE-REFERENCE.md` for qualification boundaries. SHAPE does not wrap
deployment or silently migrate a customer project.

Writes use the native Harness inline-function handoff, not a Gateway argument
claiming `approved: true`. A separate trusted customer-side MCP client obtains
fresh human form consent for the exact invoice and note. The Gateway Lambda
contains no mutation implementation, including for direct Lambda invocations.
See [the native reference](../../../docs/NATIVE-REFERENCE.md) for the interactive
client command and the synthetic process-memory persistence boundary.
