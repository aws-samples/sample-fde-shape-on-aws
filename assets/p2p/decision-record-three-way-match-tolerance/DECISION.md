# Decision Record: Three-Way-Match Tolerance

- Status: Accepted as a reusable default; customer adoption and threshold values
  require customer approval.
- Scope: Reusable.
- Version: 1.0.3.
- Date: 2026-09-21.
- Evidence status: Design rationale recorded; comparative synthetic evaluation
  has not yet been completed.

## Context

A three-way match compares supplier invoice lines with purchase-order terms and
goods-receipt evidence. A percentage-only tolerance can permit a large monetary
variance on a high-value line. An absolute-only tolerance can permit a large
relative variance on a low-value line.

The reusable asset cannot set customer thresholds, currencies, units,
materiality, approval authority, or accounting treatment. It can define a
deterministic comparison rule and its escalation boundary.

## Decision

For each required comparison, accept a variance as within tolerance only when
its magnitude is within both:

1. the applicable percentage cap; and
2. the applicable absolute cap.

Given normalized reference value `r`, observed value `o`, percentage cap `p`,
and absolute cap `a`:

```text
absolute_variance = abs(o - r)
percentage_variance = absolute_variance / abs(r) * 100

within_tolerance =
  percentage_variance <= p
  AND absolute_variance <= a
```

Apply this rule separately to each comparison required by policy, such as
invoice quantity against accepted receipt quantity and invoice unit price
against purchase-order unit price. Do not combine unrelated variances to hide a
failed line.

Use only customer-approved, effective tolerance rules. Compare values only
after authoritative unit, currency, tax, and rounding normalization. If the
reference is zero or otherwise invalid for percentage calculation, or if
normalization is unavailable, the result is undetermined and requires human
review.

Passing both caps means only that the numerical variance is within the selected
rule. It does not approve, post, release, or pay an invoice.

## Alternatives rejected

### Percentage cap only

Rejected as the reusable default because the allowed absolute exposure grows
with the reference value. It does not impose a monetary or quantity ceiling.

### Absolute cap only

Rejected as the reusable default because the allowed relative exposure grows as
the reference value decreases. It does not constrain proportional deviation.

## Consequences

- The comparison is deterministic and explains which cap passed or failed.
- A line outside either cap escalates.
- Customer policy must provide threshold values, scope, effective dates,
  currencies or units, and approval authority.
- Zero references, incompatible units or currencies, missing receipts,
  duplicate indicators, and conflicting rules remain escalation cases rather
  than numerical matches.
- Implementations need test cases at, below, and above each cap, including cases
  where only one cap passes.

## Validation record

No comparative evaluation result is claimed in version 1.0.0. Before this
decision is represented as empirically proven, run a customer-independent
synthetic evaluation covering at least:

- percentage passes and absolute fails;
- absolute passes and percentage fails;
- both pass at their exact boundaries;
- zero reference;
- negative and reversal records;
- unit and currency mismatch;
- missing or overlapping tolerance rules; and
- rounding behavior at configured precision.

Record measured outcomes in a versioned evaluation asset and update this
decision record by publishing a new version. Customer-specific cases and
thresholds must remain customer-local.
