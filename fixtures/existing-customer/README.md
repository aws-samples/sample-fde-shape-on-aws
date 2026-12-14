# Existing-customer fixture

This fixture proves that SHAPE starts from a customer-owned delivery estate
rather than an empty project.

The generated repository contains:

- four deterministic Git commits;
- an existing TypeScript CDK foundation with network, identity, and
  observability resources;
- an existing GitHub Actions release workflow and required quality gates;
- a native `agentcore/agentcore.json` project with a customer-owned runtime;
- an existing customer skill and customer-local evaluation case; and
- files that deliberately conflict with the M4 partner blueprint.

Generate a fresh repository:

```bash
node scripts/create-customer-fixture.mjs /tmp/shape-customer-repository
```

The destination must be empty. The generator never deletes or overwrites an
existing directory. SHAPE then inspects only operator-authorized paths, plans an
`EXTEND` activation, writes only missing files, and stages every proposed change
to an existing file under `.shape/staging/`.

AWS Agent Registry is optional on the customer side. Without a configured
customer Registry, repository, IaC, native AgentCore files, and the
customer-local activation manifest provide continuity. When a customer Registry
is present, `observeCustomerRegistry` reads its approved records with the
customer-authorized AWS identity and normal SDK credential chain. The adapter
adds those records as customer-local discovery context and adds only an
aggregate catalog summary to the scoped baseline. It does not copy records to
the partner portfolio, select them automatically, or grant publication
authority.
