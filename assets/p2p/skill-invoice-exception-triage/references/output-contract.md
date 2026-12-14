# Triage Output Contract

Return a concise case report with these sections.

## Disposition

- `RECOMMEND`: evidence supports a proposed next action, but no mutation was
  authorized or executed.
- `ESCALATE`: a mandatory escalation condition applies.
- `EXECUTED`: an authorized action succeeded and was verified by a fresh read.
- `NO_ACTION`: evidence supports leaving the record unchanged.

## Exception classification

State one primary classification from `SKILL.md`. Add secondary observations
only when they are independently supported.

## Evidence

For each material fact, include:

- source type: invoice, purchase order, goods receipt, supplier, tolerance rule,
  approval context, or tool result;
- evidence status: `OBSERVED`, `CALCULATED`, `POLICY`, or `UNKNOWN`;
- the field or relationship used;
- the value needed to explain the decision; and
- retrieval or calculation status.

Do not imply that an empty or partial query proves absence.

## Variance assessment

For each relevant line or amount, report:

- comparison basis;
- normalized reference and observed values;
- signed and absolute variance;
- percentage variance when defined;
- applicable percentage cap;
- applicable absolute cap; and
- result: within both caps, outside at least one cap, or undetermined.

Never provide a tolerance result when units or currencies are not comparable.

## Rule and authority

Identify the applicable rule and effective scope from retrieved evidence.
State whether approval authority was verified. Do not name an approver unless
that identity is part of the authorized customer-local execution context.

## Gaps and conflicts

List missing, ambiguous, stale, or conflicting evidence and explain how each gap
affects the disposition.

## Recommended next action

State the least invasive next action, the human role that must review it, and
the evidence that reviewer needs. Do not present a recommendation as approval.

## Tool activity

List reads, calculations, attempted operations, tool errors, and verification
reads. For a mutation, include the approval status and policy outcome. Never
claim an action occurred solely because it was requested or planned.
