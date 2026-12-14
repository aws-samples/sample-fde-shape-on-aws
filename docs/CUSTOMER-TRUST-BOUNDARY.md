# Customer-controlled access and permitted learning

The partner shares its catalog with the customer. The customer permits its own
identity to discover that catalog. This does not grant the partner access to
customer systems. Discovery, artifact retrieval, activation, execution and
returning permitted learning have separate approval and permission boundaries.

GitHub can be the partner's development repository. The partner packages a
local checkout and publishes the reusable bundle to private, versioned S3.
The supplied customer adapter retrieves that exact S3 version using IAM.
Direct GitHub retrieval is not integrated into SHAPE's activation workflow;
an agent's independent checkout is not verified activation. Repository
authorization and content validation remain separate from catalog access.
See [known limitations](KNOWN-LIMITATIONS.md) for this boundary and the curator
content-review procedure.

## Configure one recipient-safe catalog

Follow [IAM and RAM setup](CROSS-ACCOUNT-ACCESS.md) for the exact partner and
customer sequence. Create the partner Registry first, then authorize the customer
reader, share the catalog and configure separate artifact trust. A customer-owned
Registry is not required. Check quotas and logging coverage before provisioning;
do not delete shared audit infrastructure to make a sample fit.

The customer identity can search/list the exact shared registry, retrieve its
approved records, and assume the exact partner artifact-reader role with an
external ID. It has no Registry write/curation grants or direct S3/KMS grants.
Deployments use a separate customer-authorized operator identity.

Update only the newly owned partner stack to set `ConsumerSharePrincipal`,
`ArtifactReaderPrincipalArn` and the agreed external ID. Accept the matching
RAM invitation when required. These grants point from the customer to
partner-owned resources, not the reverse.

The customer artifact-reader role is restricted to `CustomerArtifactPrefix`,
default `artifacts/p2p/`. Seed the same audience-approved prefix:

```sh
npm run seed:p2p -- --stack-name=<owned-partner-stack> \
  --artifact-prefix=artifacts/p2p/
```

The publisher remains a separate trusted partner identity. A curator reviews
and approves the supplied synthetic portfolio in Registry. Never place another customer's source,
unapproved drafts or confidential material in the recipient-readable prefix.
IAM restricts the prefix; SHAPE selects exact object versions and validates
their declared content digests. These are different controls.

Search/list access reveals all approved records in the shared registry.
A metadata filter is not recipient isolation. Keep the shared registry
recipient-safe, or choose separate registries for different permitted audiences.
Registry approval does not verify referenced code. Review the source, license,
dependencies, rationale and limitations, then validate the selected version in
the customer's environment.

## Evidence stays local unless separately approved

Activation and verified proof do not automatically upload evidence to the
partner account. Raw gate evidence stays customer-local.

The separate legacy evidence-persistence command now defaults to denial for a
real export. First prepare a local preview:

```sh
npm run persist:p2p-evidence -- --events=<local-event-directory> \
  --partner-account-id=<approved-partner-account> \
  --stack-name=<approved-partner-stack> --region=<approved-region> --dry-run
```

The preview contains counts, content/destination digests and classification,
not raw customer evidence or destination coordinates. Review the actual local
payload as well as the preview. A retained legacy v1 attestation is classified
`LEGACY_OPERATOR_ATTESTED`; exporting it does not turn it into fresh verified
execution. Unknown attestation fields fail contract validation.

An authorized reviewer supplies a customer-local approval file:

```json
{
  "schemaVersion": "shape.evidence-export-approval.v1",
  "previewRef": "<exact-preview-sha256>",
  "approvedByAlias": "curator-alpha",
  "approvedAt": "<UTC-date-time>",
  "disclosureBasis": "SYNTHETIC"
}
```

Use `PARTNER_OWNED` only for material the partner has rights to disclose.
For `CUSTOMER_PERMISSION`, also supply `permissionRef`, a SHA-256 reference to
the reviewed customer permission retained locally. The reference is not that
permission's content. This is an explicit operator declaration, not a signature
service or a legal consent verifier.

Export with the same arguments plus
`--disclosure-approval=<reviewed-local-approval.json>`, without `--dry-run`.
Missing approval, changed payload, changed destination or invalid disclosure
basis fails before any AWS call. The approved logical destination includes the
partner account, Region and stack. The actual stack and evidence-writer role
must belong to that account.

Do not return raw prompts, traces, customer data or customer-specific code.
Prefer a separate synthetic reproduction and generalized decision rationale.
The next engagement selects the reviewed new version and validates again.

## What to claim

Say: “Discovery does not require exporting customer business content or raw
execution evidence. Returning permitted learning is separately approved.”

Do not say: “Nothing leaves the account.” Discovery sends requests to an
external catalog and creates identity/access metadata. Executed code requires
customer-controlled permissions and appropriate egress controls.

## AWS authority

- [Registry sharing and RAM managed permissions](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/registry-cross-account-sharing.html)
- [Registry IAM permissions and registry-wide search visibility](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/registry-iam-permissions.html)
- [Consumer validation of record metadata](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/registry-data-protection.html)
- [CloudTrail quotas, including regional shadow-trail counts](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/WhatIsCloudTrail-Limits.html)
