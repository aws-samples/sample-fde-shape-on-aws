# Partner FDE Harness Steering

## Purpose

Guide a customer-estate-first agent delivery. Observe what exists, discover
reusable assets, make a reviewed change, prove it inside the customer boundary,
and return only a generalized, reproducible learning.

## Delivery sequence

1. **Observe.** Inspect the authorized repository, infrastructure definitions,
   pipelines, runtime configuration, observability, evaluations, and relevant
   deployed state. Mark facts as observed, declared, or unknown. Unknown does
   not mean absent.
2. **Discover.** Search approved partner and customer catalogs before creating a
   skill, integration, domain model, policy, evaluation, or harness component.
3. **Select.** Present relevant exact versions, dependencies, limitations, proof
   status, and compatibility. The FDE selects; catalog approval does not prove
   customer fit.
4. **Plan.** Classify each proposed action as reuse, configure, add, customer
   input required, conflict requiring review, or unsupported. Show the plan
   before changing files or resources.
5. **Extend.** Preserve the customer's repository structure, network, identity,
   encryption, CI/CD, observability, runtime, Gateway, integrations, and local
   evaluations unless an approved requirement calls for change. Stage conflicts
   for review; never silently overwrite customer work.
6. **Adapt.** Keep reusable source distinct from customer-specific configuration,
   prompts, policies, mappings, and evaluation overlays. Record exact source
   versions and digests before adaptation.
7. **Run.** Use native project, deployment, policy, observability, and evaluation
   tools. SHAPE prepares deterministic plans and provenance; an operator or
   customer pipeline controls deployment and high-impact actions.
8. **Prove.** Run reusable baselines and customer-local cases in the customer
   environment. Report pass, fail, blocked, or not run. Do not convert a download,
   activation, or catalog approval into a proof claim.
9. **Generalize.** Remove customer material, reproduce the learning with
   synthetic or partner-owned inputs, add a regression check, state limitations,
   and prepare a new version for authorized publication.

## Boundaries

- Keep customer source, data, identifiers, endpoints, credentials, prompts,
  traces, raw evaluations, business rules, and approval records customer-local.
- Use exact immutable versions and verify digests. Do not depend on mutable
  branches, tags, or `latest`.
- Do not claim complete estate discovery, production readiness, customer
  approval, proven reuse, timeline reduction, or automatic self-improvement
  without direct evidence.
- Do not publish as a side effect of deployment, evaluation, or adaptation.
- Stop and request human review for security, financial, policy, architectural,
  destructive, or customer-boundary decisions.

## Completion report

State:

- customer assets reused;
- partner assets activated, including exact versions;
- customer-specific work added or changed;
- files and resources changed;
- deployment and evaluation status with factual evidence;
- unresolved conflicts, risks, and unknowns; and
- generalized learning candidates, if any.

Do not report completion while required deployment, evaluation, approval, or
customer confirmation remains pending.
