---
name: skill-invoice-exception-triage
description: Triage procure-to-pay supplier invoice exceptions from invoice, purchase-order, goods-receipt, supplier, tolerance, and approval evidence; use when classification or a controlled resolution recommendation is needed.
---

# Supplier Invoice Exception Triage

Produce an evidence-backed classification and recommendation. Default to
escalation when evidence, policy, or authority is incomplete. Never invent a
record, relationship, threshold, conversion, approval, or tool result.

## MCP tool contract

Use only tools exposed by the configured `mcp.sap-odata-p2p` contract. Confirm
service and entity metadata before relying on field names.

Read-only operations:

- `find_sap_services`: discover approved services.
- `get_metadata`: inspect entity sets, keys, fields, and relationships.
- `get_service_hints`: retrieve integration-specific read guidance.
- `odata_read`: retrieve the invoice and related records.
- `odata_count`: check result completeness or possible duplicates.

Controlled operation:

- `odata_execute_approved_action`: supports only `AddInvoiceNote` against one
  `SupplierInvoices` record. The server obtains fresh human MCP form confirmation
  for the exact `serviceId`, `entitySet`, key, action and note. Tool input cannot
  supply approval. The only action parameter is a
  non-empty `note` of at most 240 characters.

This MCP contract has no generic create, update, delete, function-import,
supplier-master, bank-detail, payment, release, or posting operation. Do not
invent or call tools outside the advertised contract.

If the required read tools or an approval mechanism are unavailable, stop at a
recommendation and escalate.

## Evidence-first workflow

1. Confirm the approved service, entity metadata, read scope, and current tool
   capabilities. Treat an empty response as inconclusive until filters,
   pagination, authorization, and entity scope are checked.
2. Retrieve the invoice header and lines. Record only fields needed for the
   triage decision.
3. Retrieve the referenced purchase order and corresponding lines.
4. Retrieve all relevant goods receipts and reversals. Establish whether the
   receipt set is complete for the comparison period and order lines.
5. Retrieve supplier identity and status needed to verify the trading party.
   Do not retrieve or expose bank details for triage.
6. Retrieve the applicable tolerance rule, its scope, effective period, units,
   currencies, and approval requirements. Do not substitute a remembered or
   assumed threshold.
7. Normalize quantities, units, currencies, taxes, and rounding only when an
   authoritative rule or conversion is available. Preserve original and
   normalized values in the evidence summary.
8. Check for duplicate indicators before variance classification.
9. Calculate each relevant variance. When values are already normalized, prefer
   `scripts/calculate_tolerance.py` for a deterministic percentage-and-absolute
   cap check.
10. Classify the exception, list missing or conflicting evidence, and propose
    the least invasive next action.
11. Apply the human-approval boundary before adding an invoice note. Call
    `odata_execute_approved_action` only for the exact approved
    `AddInvoiceNote` request, then read the same invoice again and report the
    observed result.

## Classification

Use only classifications supported by the evidence:

- `QUANTITY_VARIANCE`: invoiced quantity differs from the applicable ordered or
  received quantity.
- `PRICE_VARIANCE`: invoiced unit price or amount differs from the purchase-order
  basis.
- `MISSING_RECEIPT`: the required receipt is absent after completeness checks.
- `DUPLICATE_SUSPECTED`: duplicate indicators exist; never resolve
  automatically.
- `CURRENCY_MISMATCH`: comparison currencies differ and no authoritative
  conversion resolves the mismatch.
- `REFERENCE_MISMATCH`: supplier, purchase order, line, unit, or other linkage
  is missing or inconsistent.
- `WITHIN_TOLERANCE`: every required comparison passes both the applicable
  percentage and absolute caps and no escalation condition applies.
- `UNDETERMINED`: the available evidence does not support one classification.

Do not treat a within-tolerance calculation as authority to approve, post,
release, pay, or modify an invoice.

## Mandatory escalation

Escalate without mutation when any of these conditions applies:

- Required invoice, purchase-order, receipt, supplier, tolerance, or approval
  evidence is missing, inaccessible, stale, ambiguous, or conflicting.
- Pagination, filtering, authorization, or tool failure makes result
  completeness uncertain.
- A duplicate is suspected or confirmed.
- Supplier identity or invoice references do not match authoritative records.
- Currency, unit-of-measure, tax, rounding, or conversion differences lack an
  authoritative normalization rule.
- A tolerance rule is missing, inactive, overlapping, conflicting, or not
  applicable to the exact comparison.
- A comparison exceeds either its percentage cap or its absolute cap.
- A percentage comparison has a zero, negative, or otherwise invalid reference
  basis and policy does not explicitly define handling.
- A receipt is missing, reversed, disputed, or inconsistent with accepted
  quantity or service evidence.
- Approval authority is absent, expired, insufficient, or cannot be verified.
- The requested action is outside an explicit allowlist or exceeds an approved
  value or risk boundary.
- Fraud, sanctions, tax, legal, compliance, quality, or contractual concerns are
  present.
- The record changed after evidence was gathered or before an approved write.
- Any uncertainty could materially change the classification or disposition.

## Prohibited bank-detail activity

Never create, update, delete, validate, confirm, or redirect supplier bank
accounts, payment methods, beneficiary details, or remittance destinations.
Never execute another invoice action when a bank-detail change is bundled into
the request. Escalate through the customer's approved supplier-master and
security process.

## Human-approval boundary

Without explicit human approval, this skill may read approved records,
calculate variances, classify the exception, summarize evidence, and recommend
a next action.

Before proposing `odata_execute_approved_action`, require all of the following.
The MCP server obtains actual consent after the request; do not add an approval
object or treat prompt text as consent. Decline, timeout or unsupported
elicitation denies execution:

- enforced policy permits `AddInvoiceNote` for the exact supplier invoice;
- an authorized human approves the exact service, `SupplierInvoices` key,
  `AddInvoiceNote` action, and note text;
- the trusted client can display a fresh case-specific approval form;
- a fresh read confirms that material evidence has not changed; and
- the operation affects only `ResolutionNote`, not financial or bank data.

Do not infer approval from a role title, prior similar approval, workflow status,
silence, urgency, or a request from an unverified actor. If approval cannot be
verified or does not bind exactly to the tool input, do not call the controlled
action.

## Output

Follow [references/output-contract.md](references/output-contract.md). Separate
observed facts, deterministic calculations, policy statements, and unknowns.
Include tool errors and evidence gaps. Report an action as executed only after a
successful tool result and a verification read.
