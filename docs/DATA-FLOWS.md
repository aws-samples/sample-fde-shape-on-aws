# SHAPE data flows

The [AWS architecture](AWS-ARCHITECTURE.md) shows what runs where. These two
flows show what happens in order, using the current implementation. They are
not prompts that a builder must memorize: a configured coding agent can
orchestrate the same maintained [workflows](WORKFLOWS.md).

## Partner: publish and curate

![A builder prepares and validates a local draft. An authorized publisher uploads it to S3 and submits the Registry record. A separate curator reviews the exact artifact before approving the record for discovery.](images/shape-publish-curate-flow.svg)

[Open the editable SVG](images/shape-publish-curate-flow.svg).

Start with [local intake](INTAKE.md) if you have an existing asset. The
builder can stop after reviewing the draft. No upload or Registry submission
occurs until an authorized publisher takes the next step.

| Stage              | Information exchanged                                                                                                                                      | Decision boundary                                                                                                   |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Prepare and upload | Permitted source, decisions, tests and metadata become a private S3 bundle with an exact object version and SHA-256 digest.                                | The publisher must have rights to reuse the material. Customer data is not automatically included.                  |
| Submit             | The authorized publisher creates/submits a Registry record with the descriptor and exact artifact reference.                                               | Registry controls the real pending state. Submission is not approval.                                               |
| Review             | The curator reads pending metadata, then separately retrieves the exact bundle, verifies its digest and reviews its content, decisions, tests and license. | Generic SHAPE review returns metadata/status, not unpacked files. Content review is a separate operator step today. |
| Approve            | The authorized curator changes the exact record's status in Registry.                                                                                      | Approval makes the record discoverable; it does not package or upload the artifact.                                 |

There is no SHAPE-local approval database. The discovery MCP endpoint does not
provide curator operations; use Registry's console/control plane or a trusted
SHAPE publication adapter with separate authority.

The generic approval adapter does not require an artifact-review receipt.
Do not mistake a successful review call for content inspection. See
[KL-001 and the current curator procedure](KNOWN-LIMITATIONS.md#kl-001-generic-curator-review-does-not-retrieve-artifact-contents).
The narrower P2P promotion helper verifies its prepared bundle; that is not a
generic curator content-review experience.

GitHub can be the development repository. In this release, an authorized local
checkout is packaged and delivered through S3, not retrieved from a GitHub URL
by the customer workflow. See [KL-002](KNOWN-LIMITATIONS.md#kl-002-direct-github-artifact-delivery-is-not-integrated).

## Customer: discover and activate

![A customer engineer describes a problem to the coding agent, discovers approved assets, approves an exact selection, and receives a SHAPE-verified installation plan. A separate plan approval precedes activation. Native validation is a later, separately authorized operation.](images/shape-discover-activate-flow.svg)

[Open the editable SVG](images/shape-discover-activate-flow.svg).

| Stage              | Information exchanged                                                                                                                                                                                  | Decision boundary                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Discover           | An authorized query goes to the shared partner Registry; approved metadata describes candidate versions, fit and related assets. Decision contents are read when available, not invented from a title. | The coding agent uses its configured model. A search result is neither customer consent nor proof that code is safe. |
| Select and prepare | The exact selection and dependencies are reviewed. SHAPE refreshes approved metadata, reads the pinned S3 versions, checks integrity and prepares a scoped file-change plan.                           | Human selection approval precedes artifact preparation. Preparation does not install anything.                       |
| Activate           | The human reviews the actual paths and conflicts, then approves that exact plan. SHAPE installs selected content and records origin; conflicts are staged.                                             | Separate plan approval is required. Agent-written approval is not a fallback.                                        |
| Validate           | A separately installed trusted adapter runs the customer's native checks against the activated content and retains proof.                                                                              | Activation alone is not execution proof. Missing authority or a missing adapter stops native validation.             |

The customer does not need a second Registry. Catalog access, artifact reads
and execution rights are separate. Local adaptations, receipts and raw proof
stay in the customer's environment. Returning permitted learning to the partner
is a separate disclosure and publication process, not an activation side effect.

See [partner setup](PARTNER-SETUP.md), [customer setup](CUSTOMER-SETUP.md),
[IAM/RAM configuration](CROSS-ACCOUNT-ACCESS.md) and
[what an asset contains](ASSET-ANATOMY.md). SVG editing and icon attribution are
in [the image notes](images/README.md).
