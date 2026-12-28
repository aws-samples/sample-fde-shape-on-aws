# P2P writeback Cedar policy pack v1

> This is sample code, for non-production usage. You should work with your security and legal teams to meet your organizational security, regulatory and compliance requirements before deployment.

This customer-independent reference pack defines the Project SHAPE M5
authorization boundary for purchase-to-pay reads and writeback. It permits a
small allow list of low-risk reads, permits controlled writes only with
explicit approval context, and forbids bank-detail changes and deletes.

## Contents

- `policies.cedar` contains the Cedar permit and forbid policies.
- `schema.json` declares the `ShapeP2P` entities, action groups, and contexts.
- `entities.json` contains synthetic, non-customer entity examples.
- `authorization-tests.json` declares table-driven authorization intent.
- `asset-template.json` contains reusable publication metadata. SHAPE binds
  the immutable S3 version and SHA-256 digest when the asset is seeded.

## Authorization model

Low-risk reads require an active `ShapeP2P::Workload` and a matching generic
`scope` attribute on the workload and resource. The allow list includes
supplier, invoice, purchase-order, goods-receipt, and invoice-exception reads.

Every controlled write has its own permit. The approval context must:

1. assert `approved` as true;
2. include a non-empty `approvalId`;
3. name the exact requested action; and
4. reference the exact requested resource.

The approval attribute is optional at the request-schema boundary so a missing
approval can be evaluated as a normal default-deny authorization request. Each
controlled-write permit explicitly checks `context has approval` before reading
the approval fields.

The application must construct this context from a trusted approval verifier.
Agent input, end-user input, tool arguments, or model output must never be
treated as approval evidence without independent verification.

`BankDetailChangeActions` and `DeleteActions` are covered by unconditional
`forbid` policies. Approval context does not override those forbids. New bank
or delete operations must be added to the corresponding schema action group;
unlisted operations remain implicitly denied because no permit covers them.

## Integration boundary

This pack is policy source, not a deployment. A customer-owned implementation
must map local identities and records to the declared entities, replace the
synthetic scope aliases, verify approvals, invoke Cedar before side effects,
deny on input/evaluation errors, and retain its own audit evidence.

The pack does not claim that Amazon Bedrock AgentCore Policy, Amazon Verified
Permissions, an ERP, or any other service enforces these policies. Service
integration and end-to-end enforcement must be tested in the customer-owned
environment.

## Validation

Run the executable repository tests:

```bash
node_modules/.bin/vitest run tests/p2p/p2p-cedar-policy.test.ts
UV_CACHE_DIR=.uv-cache uv run pytest -q tests/python/test_p2p_policy_pack.py
```

The TypeScript suite uses official `@cedar-policy/cedar-wasm` 4.13.0 APIs for
every declared case. It parses the actual policy set and schema, validates the
actual policies against that schema in strict mode, parses the entities and
action-specific context with the schema, and executes authorization with
request validation enabled. The Python suite provides supplemental artifact
integrity and coverage checks.

These repository tests prove policy behavior for the synthetic cases. They do
not prove that Amazon Bedrock AgentCore Policy, Amazon Verified Permissions, an
ERP, or another deployed runtime invokes or enforces this pack. That
integration and fail-closed behavior remain customer-environment obligations.

## Versioning

This version is `policy-pack.p2p-writeback-v1@1.0.3`. Changes to actions,
approval fields, entity shapes, or authorization outcomes require a new exact
asset version and refreshed artifact digests.
