# AWS qualification — November 16, 2026

The local candidate passed the selected two-account AWS reference workflow in
`us-west-2`. This is evidence of actual AWS execution on synthetic data, not
production readiness, real customer adoption or publication approval.

## Verified outcomes

| Boundary                          | Observed result                                                                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Partner catalog and storage       | Eight synthetic assets approved; private/versioned storage and anonymous denial checked before upload                                            |
| Customer discovery                | Exact run-owned RAM share accepted; customer discovered the approved catalog                                                                     |
| Artifact retrieval and activation | External-ID reader assumption, immutable S3 version/SHA-256 verification and conflict-safe activation passed                                     |
| Least privilege                   | Customer publication, curation, unrelated-catalog access, wrong external ID and out-of-prefix artifact reads denied                              |
| Native deployment                 | Two fresh CLI-generated customer projects deployed with IAM Gateways, exact selected skills, custom evaluators and exact-ARN ENFORCE policies    |
| Engagement A                      | Fresh invocation classified `SYN-INVOICE-010` as `QUANTITY_VARIANCE`, with `ESCALATE` and required escalation                                    |
| Engagement B                      | Fresh invocation classified `SYN-INVOICE-011` as `MISSING_RECEIPT`, with `ESCALATE` and required escalation                                      |
| Backend gates                     | Both completed responses, reviewed case oracles, successful actual Gateway reads, AWS custom evaluation and invalid-approval write denial passed |
| Revision and reuse                | Blueprint, evaluation and decision revisions approved through separate publisher/curator roles; B rediscovered exact 1.1 versions                |
| Immutable history                 | All three prior 1.0 artifact versions and all three new revision digests verified against actual S3 bytes                                        |
| Verified lineage                  | Evaluation-pack reuse validated across two distinct simulated engagements of the same pod, using fresh v2 `LIVE_AWS` attestations                |

Qualification selected `us.anthropic.claude-sonnet-4-6` explicitly. It did not
change the product's global model default. Native proof used the installed
`p2p-live-agentcore` adapter version 1.2.0. Earlier failed attempts remain failed
and privately retained; they were not relabeled passing execution. B passed its
first fresh attempt after the practical fixes.

The selected customer-local Python business evaluator independently passed both
actual model reports at 0.9. Classification, disposition and escalation matched;
free-form recommended-action text was required but not independently established
as semantically correct. These two reviewed cases do not establish that every
case in the evaluation pack was executed in AWS.

## Evidence and limitations

Proof binds the selected activation, native configuration, system prompt,
policies, invocation prompt and reviewed case oracle. Evaluation uses real AWS
session-scoped spans. Missing tool arguments are joined only from observed
structured assistant records with matching trace and call IDs; original sources
and correlation digests remain private. Backend FAIL is not overridden. The
custom evaluator passed; optional built-in skill evaluators are not qualified.

The promotion declarations are explicit synthetic test fixtures. No real
customer consent, learning disclosure, independent adoption or delivery
compression is claimed. Raw customer-local evidence was not uploaded to the
partner catalog.

The catalog adapter indexes each asset's current approved version. Historical
Registry queries are not supplied; earlier immutable bytes and pinned
activation/proof snapshots are retained. Partners can add a historical index
through the catalog seam.

The SAP-shaped Lambda is an in-memory fixture, not a production SAP connector or
durable write store. Native qualification covers read-only decisions and denied
invalid writes, not authenticated human approvals or successful durable writes.
Partner-supplied connectors, approval authorities and operational controls need
their own qualification. See [native reference boundaries](NATIVE-REFERENCE.md).

## Owned cleanup

Cleanup began only after both proofs and paired verification passed. All four
exact run-owned stacks reached `DELETE_COMPLETE`. Five owned buckets and six
owned log groups were removed after private version/checksum archives; fresh AWS
reads verified their absence. Archived test data/logs remain recoverable. The
owned retained KMS key is pending deletion with a seven-day recovery window.

The 16 partner and six customer pre-existing stack statuses/update timestamps
are unchanged. Regional partner trail count is four after removal of this run's
own trail. Active older trails, shared bootstrap resources and shared
span/evaluation log groups were not deleted. The shared `aws/spans` group's
presence was verified after cleanup. Retained test-bucket access logging was
stopped only after the owned services were deleted, preventing archive reads
from continuously producing new test logs.

## Release decision

Local tests now pass on both supported Node versions: 394 JavaScript tests across
63 files, plus 54 Python tests. The earlier native qualification itself preceded the
additional recording tests. Security disposition, license/notices and
publication clearance, reviewed Git history and clean hosted release-candidate
CI remain open. This qualification was completed before the private-repository
checkpoint. Preserving source in private Git is not publication clearance.
See [release readiness](RELEASE-READINESS.md) before
recording public claims or initiating AWS Samples submission.

## Scope of this record

This page documents the dated qualification above, not a maintained recording
environment. Personal operator receipts and repeatable recording instructions
are kept outside this source distribution. Qualify the exact candidate and
chosen client before making new claims. Use [sample usages](SAMPLE-USAGE.md)
for the shipped examples.
