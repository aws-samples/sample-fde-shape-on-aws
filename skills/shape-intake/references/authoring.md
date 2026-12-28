# Authoring from existing work

Use [the synthetic portfolio](../assets/example/portfolio.json) as a shape
example, never as a source of real names, licenses, approvals or test results.
Read the matching example files only. In a SHAPE checkout consult
`contracts/shape.asset.v1.json` and `contracts/shape.activation-recipe.v1.json`
for exact constraints. Without a checkout, use the installed CLI for feedback.

| Evidence                        | Kind              | What to prepare                                                                                                                                       |
| ------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Skill instructions              | SKILL             | [Template](../assets/example/skill/asset-template.json), native definition and actual SKILL.md as supplemental data.                                  |
| A2A card                        | AGENT             | [Card](../assets/example/agent/agent-card.json) as definition with its actual schema version; no supplemental descriptor. Never invent a service URL. |
| MCP server and tool definitions | MCP               | Server definition and tool list as supplemental JSON, each with its actual schema version. Request missing definitions; do not run the server.        |
| Test cases and grading criteria | EVALUATION_PACK   | Synthetic cases, expected results, evaluator instructions and blind spots.                                                                            |
| Terminology and mappings        | DOMAIN_PACK       | Generalized definitions, sources and scope limits.                                                                                                    |
| Guardrails and controls         | POLICY_PACK       | Policy, applicability and allow/deny examples.                                                                                                        |
| Steering and operating guidance | DELIVERY_GUIDE    | Instructions, intended audience and placement.                                                                                                        |
| Choice with alternatives        | DECISION_RECORD   | Context, alternatives, choice, consequences and evidence gaps.                                                                                        |
| Reusable composition            | HARNESS_BLUEPRINT | [Recipe](../assets/example/blueprint/extend.json), exact dependencies, placements, checks and handoffs.                                               |

Use the Registry schema version, not the application version. For the example
card, `dataSchemaVersion` is `0.3` and `protocolVersion` is `0.3.0`.
Set `recordType` exactly as follows before drafting the template:

| Asset kind               | Registry recordType |
| ------------------------ | ------------------- |
| SKILL                    | SKILL               |
| AGENT                    | AGENT               |
| MCP                      | MCP                 |
| All other built-in kinds | CUSTOM              |

CUSTOM entries have no native descriptor. For MCP use the same portfolio keys as SKILL,
pointing to server and tools JSON instead. For CUSTOM start from the
[blueprint template](../assets/example/blueprint/asset-template.json),
change the kind and replace all example values. Keep the directory for each
asset separate; all packaged files under it are part of the contribution.

Confirm primary and secondary team aliases, license, provenance, version,
changelog, compatible targets, limits and data boundary with the owner.
Keep customer identifiers, endpoints and raw evidence out. Use COMMUNITY
unless an actual review supports a higher tier. Use DRAFT for work in
progress. Before submission a publisher must prepare and revalidate the
release bytes with PUBLISHED for activation; this field cannot approve a
Registry record. Never add an S3 location or digest to a source template.
Use short, separate entries in `proof.knownLimitations` (10–240 characters
each). Separate the action the asset cannot authorize from untested behavior.
Use NONE or DOCUMENTED as appropriate; GATED requires a real baseline
evaluation reference. Declared checks are not passed checks.

For revisions start from the permitted prior version, preserve its history,
choose a new exact version, record what changed and why, and update lineage,
dependencies and recipe references together. Do not overwrite previous bytes.

Every asset needs at least one real activation recipe reference. Confirm
an existing recipe includes the new exact version or offer a minimal
companion blueprint based on the example. Include only selected components
and explicit destinations; stage conflicts for review. Ensure the blueprint
declares the exact component dependencies and places the rationale where
needed. If missing, stop at an incomplete draft and request the owner or
destination rather than fabricating a reference.
