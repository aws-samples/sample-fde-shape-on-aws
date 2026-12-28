---
name: receipt-check
description: Match receipt lines by ID because suppliers can reorder lines. Flag missing or duplicate IDs for review. A match never authorizes payment.
---

# Check a receipt

Use only authorized inputs. Match each order line to exactly one receipt line by ID.
Report quantity differences. Flag missing or duplicate IDs for human review.
Do not write inventory or authorize payment.

**Why:** Suppliers can reorder lines. Matching by position can hide a shortage
even when both documents contain the same number of lines. Test by reversing
two lines and then removing one. This is a suggested check, not a measured result.
