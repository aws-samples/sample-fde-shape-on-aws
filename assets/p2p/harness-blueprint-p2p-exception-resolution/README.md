# P2P exception-resolution harness blueprint

> This is sample code, for non-production usage. You should work with your security and legal teams to meet your organizational security, regulatory and compliance requirements before deployment.

This `HARNESS_BLUEPRINT` is a reusable Amazon Bedrock AgentCore project
template for supplier-invoice exception resolution. It combines the exact M5
skill, SAP-shaped MCP, domain, evaluation, policy, delivery-guide, and decision
assets without embedding customer data or environment identifiers.

The asset is a source template, not a deployed agent. SHAPE may inspect a
customer-owned repository, create a dry-run activation plan, copy missing
files, and stage conflicting files under `.shape/staging/`. SHAPE does not run
AgentCore deployment or evaluation operations.

## Layout

```text
.
├── asset-template.json
├── recipes/
│   ├── adapt.json
│   ├── bootstrap.json
│   └── extend.json
└── template/
    ├── agentcore/
    │   ├── agentcore.json
    │   └── aws-targets.json
    ├── app/P2PExceptionAgent/
    │   ├── __init__.py
    │   ├── main.py
    │   ├── orchestration.py
    │   ├── pyproject.toml
    │   └── settings.py
    ├── config/
    │   ├── component-bindings.json
    │   ├── p2p-evaluation.json
    │   ├── p2p-writeback-policy.json
    │   └── sap-odata-p2p.json
    └── tests/test_contract.py
```

`agentcore/agentcore.json` follows the current AgentCore CLI project schema.
The Python application exposes a `BedrockAgentCoreApp` entrypoint and a
Strands `Agent` assembly function. It loads customer-local settings from
environment variables and fails closed until the required model, integration
profile, and credential reference are provided. Writeback remains disabled
unless the operator explicitly enables it and the policy-enforced integration
supplies approval context.

The starter accepts only `TRIAGE` (the default read-only request) and `UPDATE`
(an explicit request for a customer-adapter writeback). Unknown or non-string
operations are rejected. `UPDATE` does not execute a write or grant approval;
the customer-owned adapter and policy-enforced integration remain responsible
for those boundaries.

## Activation modes

- `BOOTSTRAP` creates the reusable foundation in a repository that has no
  relevant AgentCore project.
- `EXTEND` is the default for the existing-customer fixture. It preserves the
  customer's infrastructure, workflow, skill, evaluation overlay, and source
  history. The proposed merge into `agentcore/agentcore.json` is staged for
  review while the P2P runtime is added under its own application directory.
- `ADAPT` places selected source and configuration under
  `components/p2p-exception-resolution/` so a different customer-owned
  orchestration pattern can integrate it deliberately.

Every placement uses `STAGE_FOR_REVIEW` on conflict. No recipe authorizes an
overwrite.

## Operator handoff

After reviewing staged changes and supplying customer-local inputs, the
operator runs the native commands from the working directories declared in
the selected recipe:

```text
agentcore validate
agentcore package
agentcore deploy
agentcore run eval
```

These are structured handoffs only. In particular, the presence of the
`deploy` operation in a recipe does not cause SHAPE to deploy anything. The
operator or a customer-owned delivery pipeline remains responsible for
credentials, IAM review, network configuration, packaging, deployment,
invocation, evaluation registration, evaluation execution, and release
approval.

The evaluation pack contains reusable synthetic cases and evaluator
definitions. Customer-local cases and traces remain in the customer
repository and are not copied into this asset or the partner portfolio.

## Validation

From the repository root:

```bash
npx vitest run tests/p2p/harness-blueprint-p2p.test.ts
```

The focused suite validates the asset and recipes against the published SHAPE
contracts, verifies the exact component graph and template sources, checks the
existing-customer preservation boundary, and rejects account/customer
identifiers or executable deployment behavior.
