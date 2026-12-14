# SHAPE contracts

These JSON Schema 2020-12 contracts define the portable data boundary between
the partner portfolio, the FDE builder workspace, and the customer-owned
implementation. Contract schemas contain references and facts, not reusable
artifact bodies, customer evidence, credentials, or deployment authority.

## Privacy classifications

Every contract field description starts with one of these classifications:

| Classification            | Meaning                                                                                                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC`                  | May be disclosed publicly, such as a license identifier.                                                                                                               |
| `PARTNER-SAFE`            | Customer-independent metadata suitable for a reusable partner catalog or sanitized lifecycle evidence.                                                                 |
| `PARTNER-CONFIDENTIAL`    | Partner-internal metadata, such as owner, pod, engagement, artifact-location, or portfolio-review aliases. It must not contain customer identity or customer material. |
| `PARTNER-ASSET-REFERENCE` | Exact version, digest, or path reference to a reusable partner asset. It does not contain artifact bytes.                                                              |
| `CUSTOMER-LOCAL`          | Remains in the customer repository or customer environment and is not partner evidence by default.                                                                     |
| `CUSTOMER-LOCAL-TEMPLATE` | A customer-relative path or instruction declared by a reusable recipe and resolved only inside the customer workspace.                                                 |

Aliases are non-identifying labels. They must not contain account IDs, ARNs,
hostnames, URLs, credentials, customer names, or person identifiers. A digest
proves byte identity; it does not authorize content to cross a boundary.

## Schemas and examples

| Schema                              | Valid example                             | Invalid example                                               | Invalid condition                                                   |
| ----------------------------------- | ----------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------- |
| `shape.asset.v1.json`               | `examples/valid/asset.json`               | `examples/invalid/asset-customer-data.json`                   | A partner-catalog asset declares customer data.                     |
| `shape.customer-baseline.v1.json`   | `examples/valid/customer-baseline.json`   | `examples/invalid/customer-baseline-hostname.json`            | A customer-local endpoint alias contains a hostname.                |
| `shape.activation-recipe.v1.json`   | `examples/valid/activation-recipe.json`   | `examples/invalid/activation-recipe-overwrite.json`           | A placement requests overwrite instead of conflict staging.         |
| `shape.activation-plan.v1.json`     | `examples/valid/activation-plan.json`     | `examples/invalid/activation-plan-wall-clock.json`            | A deterministic plan includes a wall-clock field.                   |
| `shape.activation-manifest.v1.json` | `examples/valid/activation-manifest.json` | `examples/invalid/activation-manifest-zero-revision.json`     | An append-only manifest uses revision zero.                         |
| `shape.proof-attestation.v1.json`   | `examples/valid/proof-attestation.json`   | `examples/invalid/proof-attestation-overridden-proven.json`   | A digest override is reported as eligible and proven.               |
| `shape.promotion-candidate.v1.json` | `examples/valid/promotion-candidate.json` | `examples/invalid/promotion-candidate-customer-specific.json` | A candidate claims customer-specific reproduction.                  |
| `shape.events.v1.json`              | `examples/valid/events.json`              | `examples/invalid/events-customer-name.json`                  | A partner lifecycle event contains a forbidden customer-name field. |

Schema validation is necessary but not sufficient for cross-field and
serialized-size rules. SHAPE core additionally checks deterministic ordering,
changelog-head equality, immutable-source semantics, exact overlap bands,
manifest sequencing, recursive privacy boundaries, and the 102,400-character
asset-envelope limit.
