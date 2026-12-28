# What a SHAPE asset contains

A SHAPE asset is reusable content plus a contract for informed reuse. The next
pod should understand what it does, why it was built, when it fits and what
still needs validation—not just receive a link to code.

AWS Agent Registry already supplies the catalog, native descriptors, discovery
and approval state. SHAPE adds a consistent reuse contract and the verified
handoff into a customer project. It does not recreate Registry.

## Supported asset types

The [asset schema](../contracts/shape.asset.v1.json) defines nine built-in kinds.
The three native kinds preserve their corresponding Registry record types;
the other kinds use Registry `CUSTOM` records.

| Reusable content                     | SHAPE kind          | Registry record type | Existing example or support boundary                                                                                                          |
| ------------------------------------ | ------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Skills                               | `SKILL`             | `SKILL`              | [Invoice exception skill](../assets/p2p/skill-invoice-exception-triage/SKILL.md).                                                             |
| Agent definitions/cards              | `AGENT`             | `AGENT`              | [Native agent-card serialization](../packages/core/src/registry/serialization.ts); no standalone `AGENT` record starter in the P2P portfolio. |
| MCP servers/connectors               | `MCP`               | `MCP`                | [SAP-shaped connector](../assets/p2p/mcp-sap-odata-p2p/README.md).                                                                            |
| Harness blueprints                   | `HARNESS_BLUEPRINT` | `CUSTOM`             | [P2P blueprint and recipes](../assets/p2p/harness-blueprint-p2p-exception-resolution/README.md).                                              |
| Evaluation packs                     | `EVALUATION_PACK`   | `CUSTOM`             | [Invoice evaluation pack](../assets/p2p/evaluation-pack-invoice-exception-v1/README.md).                                                      |
| Domain/context packs                 | `DOMAIN_PACK`       | `CUSTOM`             | [P2P domain definitions](../assets/p2p/domain-pack-p2p-v1/README.md).                                                                         |
| Policy packs                         | `POLICY_PACK`       | `CUSTOM`             | [Writeback policy and authorization cases](../assets/p2p/policy-pack-p2p-writeback-v1/README.md).                                             |
| Steering content and delivery guides | `DELIVERY_GUIDE`    | `CUSTOM`             | [Partner delivery steering](../assets/p2p/delivery-guide-partner-fde-harness-steering/GUIDE.md).                                              |
| Decision records                     | `DECISION_RECORD`   | `CUSTOM`             | [Three-way-match rationale](../assets/p2p/decision-record-three-way-match-tolerance/DECISION.md).                                             |

The separate [intake walkthrough](INTAKE.md) includes a
[standalone A2A agent card](../skills/shape-intake/assets/example/agent/agent-card.json).
It packages a descriptor without starting an agent.

Partners can also define validated namespaced kinds, such as
`com.partner.document-rule`, published as `CUSTOM`. The
[independent extension example](../reference/partner-extension/workflow.mjs)
demonstrates that seam without adding its domain to the kernel.

Type support means reuse contracts, exact version/source binding, catalog
publication and recipe-driven placement. It does not automatically deploy an
agent, connect an MCP server or run an evaluation. Native execution requires
the appropriate customer tooling and trusted adapters.

There is no separate `STEERING` kind. The shipped delivery guide is copied
to `docs/delivery/partner-fde-harness-steering.md` by its
[activation recipe](../assets/p2p/harness-blueprint-p2p-exception-resolution/recipes/bootstrap.json).
This is not automatic installation into a coding agent's steering configuration.
Client-specific placement and loading must be explicitly configured and tested.

## The six things to look for

| Part                       | What the next engineer receives                                                                                      | Existing example                                                                                                            |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Working content            | Instructions, code, configuration, tests or a deployable starting point.                                             | An invoice-triage skill and a deterministic tolerance calculator.                                                           |
| Ownership and exact source | Owner, version, license, provenance, changelog and a published source version/digest.                                | Version `1.0.1`, maintainer aliases and the immutable S3 binding added at publication.                                      |
| Fit and dependencies       | Applicable tasks, prerequisites, incompatible conditions and exact related asset versions.                           | Requires authoritative invoice evidence and customer-local approval rules; prohibits autonomous bank-detail changes.        |
| Decision rationale         | Context, choice, rejected alternatives, consequences and evidence gaps. This can be its own linked, versioned asset. | A decision to require both percentage and absolute tolerance caps.                                                          |
| Activation instructions    | Which components to use, where files belong and what to do about conflicts.                                          | A blueprint recipe composes the skill, connector, policy, evaluations and decision record; conflicts are staged for review. |
| Validation expectations    | Evaluation references, enforcement expectations and known limitations.                                               | Customer-specific thresholds are not supplied. Declared requirements are not a measured PASS.                               |

These are reusable content and declared contracts, not assurance that every
asset is safe or suitable. The customer still selects, adapts and validates it.

## Open a real example

These files already exist in this repository; the tree is an excerpt, not a
new proposed format:

```text
assets/p2p/
├── skill-invoice-exception-triage/
│   ├── asset-template.json             # reuse metadata before publication
│   ├── SKILL.md                        # evidence-first triage instructions
│   ├── registry/definition.json        # native Registry skill descriptor
│   ├── references/output-contract.md   # expected structured result
│   └── scripts/calculate_tolerance.py  # deterministic comparison
├── decision-record-three-way-match-tolerance/
│   ├── asset-template.json             # independent owner/version/fit
│   └── DECISION.md                     # why, alternatives, consequences
└── harness-blueprint-p2p-exception-resolution/
    ├── asset-template.json
    └── recipes/bootstrap.json          # exact composition and placements
```

Read the [skill's metadata](../assets/p2p/skill-invoice-exception-triage/asset-template.json),
[instructions](../assets/p2p/skill-invoice-exception-triage/SKILL.md),
[native descriptor](../assets/p2p/skill-invoice-exception-triage/registry/definition.json)
and [activation recipe](../assets/p2p/harness-blueprint-p2p-exception-resolution/recipes/bootstrap.json).
The publisher fills the source URI, immutable reference and digest when binding
the package; the template alone is not a published artifact.

### How the decision travels with the code

The [three-way-match decision](../assets/p2p/decision-record-three-way-match-tolerance/DECISION.md)
explains why a percentage-only cap can allow excessive absolute exposure and
an absolute-only cap can allow excessive relative exposure. The reusable choice
is to require both caps, with undetermined cases escalated for human review.
Customer thresholds and authority remain customer-local.

This decision is an independently versioned `DECISION_RECORD`, not a paragraph
hidden in a demo. The blueprint's bootstrap recipe includes both
`skill.invoice-exception-triage@1.0.1` and
`decision-record.three-way-match-tolerance@1.0.1`, with explicit placements.
The skill itself does **not** declare that decision as a dependency; the
blueprint provides the composition. Selecting a skill alone does not
automatically install every related decision.

The decision explicitly says its comparative synthetic evaluation has not
been completed. That gap travels with the rationale. A future measured result
should be published as a new version, not asserted retrospectively.

## What lives where

| Location                | Contents and responsibility                                                                                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Partner Registry        | Native or custom descriptors, asset identity and actual approval state. The current SHAPE integration binds delivery to exact S3 source coordinates and a digest. |
| Partner S3              | The published bundle: content, bound asset metadata and any included recipes/references. Referenced assets may have separate bundles.                             |
| Customer repository     | Files selected by the activation recipe, including decision records when composed into that selection.                                                            |
| Customer-local `.shape` | Activation provenance, snapshots, adaptation records and proof when native checks are run. Keep private working state out of Git.                                 |

An `asset-template.json` field such as `publicationState: "PUBLISHED"` does not
change Registry's real status. Likewise `proof.enforcement: "GATED"` declares
an expectation; it is not evidence that a gate passed.

## Extend without starting over

Use the [asset contract](../contracts/shape.asset.v1.json) and
[activation-recipe contract](../contracts/shape.activation-recipe.v1.json).
A partner can replace the invoice example with its own skill, connector,
policy, evaluation, decision record or blueprint while retaining the same
reuse and approval boundaries.

See [partner extension](PARTNER-ADOPTION.md), [sample usages](SAMPLE-USAGE.md),
[publish/discover flows](DATA-FLOWS.md) and
[current delivery and curator-review limits](KNOWN-LIMITATIONS.md).
