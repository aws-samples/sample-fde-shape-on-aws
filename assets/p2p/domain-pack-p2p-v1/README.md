# P2P Domain Pack v1

> This is sample code, for non-production usage. You should work with your security and legal teams to meet your organizational security, regulatory and compliance requirements before deployment.

Customer-independent OWL and SHACL assets for synthetic procure-to-pay invoice
matching. The ontology covers suppliers, invoices, purchase orders, goods
receipts, line items, exception types, tolerance rules, and approval authorities.

## Constraint semantics

- Every `Invoice` references exactly one `Supplier`.
- Every `ToleranceRule` has one non-negative percentage cap and one
  non-negative absolute quantity cap.
- Positive invoice quantity variance must be within both caps. The effective
  allowance is therefore the lower of `ordered quantity * percentage / 100` and
  the absolute quantity cap.
- A `GoodsReceipt` date cannot precede the date of its referenced
  `PurchaseOrder`.

All examples are synthetic and contain no customer identifiers or customer data.
Quantity values are assumed to use an already-normalized line-item unit.
`asset-template.json` records the exact version, ownership roles,
compatibility, limitations, and customer-independent boundary. SHAPE adds the
immutable artifact location and digest during publication.

## Validate

From the repository root:

```bash
pytest tests/python/test_p2p_domain_pack.py
```

Direct `pyshacl` checks:

```bash
pyshacl -s assets/p2p/domain-pack-p2p-v1/shapes.ttl \
  -e assets/p2p/domain-pack-p2p-v1/ontology.ttl \
  assets/p2p/domain-pack-p2p-v1/fixtures/valid.ttl

pyshacl -s assets/p2p/domain-pack-p2p-v1/shapes.ttl \
  -e assets/p2p/domain-pack-p2p-v1/ontology.ttl \
  assets/p2p/domain-pack-p2p-v1/fixtures/invalid/goods-receipt-before-order.ttl
```

The second command is expected to exit non-zero.
