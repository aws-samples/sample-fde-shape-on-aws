# Release readiness

Functional qualification, dependency security and publication approval are
separate gates. This reference implementation is not a turnkey production
service.

## Qualify the exact candidate

Use the locked install and all repository gates on supported Node 22 and 24:

```sh
npm ci
npm ci --prefix infra/customer-fixture/repository
UV_CACHE_DIR=.uv-cache uv sync --locked
npm run verify
```

The gates cover formatting, lint, typecheck, JavaScript/Python tests, standalone
build, pinned native CLI smoke, licenses, prerelease dependencies, current-tree
secrets and dependency audits. `npm run verify` remains fail-closed for an
unavailable audit, an unresolved advisory or a missing/tampered installed repair.
Do not disable a failing security gate to get a green demo.

The older source-cleanup qualification was a dated result, not an assertion
that its dependency graph remains clear. The December 7 hosted audit flagged
minimatch and filelock. The targeted fixes and strict installed-byte checks are
documented in [dependency remediation](DEPENDENCY-REMEDIATION.md). Qualify the
current lockfiles against current advisory data before pushing, then verify the
hosted checks for the exact pushed commit. CI also runs daily to detect drift;
Dependabot checks weekly. No result is broader bundled-code or publication
clearance.

The [November 16 AWS qualification](AWS-QUALIFICATION.md) is dated historical
evidence of real two-account execution on synthetic data. It is not proof that
every later commit or every client is qualified. Automated approval responses
are simulated test inputs, not independent human consent.

## Release and deployment checks

### Guided installation scope

The guided [installer and configuration path](INSTALLATION.md) adds local
software acquisition, reviewed CloudFormation provisioning, role-profile
generation, explicit connection binding and starter-only content review.
These operations introduce AWS-write and trust-policy scope that needs fresh
security assessment. The core library,
Registry lifecycle and activation/approval primitives remain unchanged.
Local qualification covers an isolated macOS arm64 install with managed Node,
uv and Python, repeat installation, both real AWS connection modes and a
customer-side digest-verified immutable S3 read. It does not claim native
execution, new publication or genuine coding-agent consent from those checks.

CI includes clean installer jobs for macOS and Linux. Verify their actual
results on the exact pushed candidate before claiming hosted or broader
platform qualification. Test source retrieval from the distribution channel your users will install from.

### Controlled sample writes and resource bounds

The native sample's Gateway and Lambda are read-only. Write requests use
AgentCore inline functions and a separate trusted customer-side MCP client
whose server obtains fresh human form consent for the exact invoice and note.
Model approval fields and receipt-name patterns are not accepted as consent.
The sample's process-memory records do not establish durable SAP persistence.
See [native execution](NATIVE-REFERENCE.md).

Packaging, download and activation have finite, operator-configured resource
bounds; model workflow arguments cannot change them. Recovery preserves the
original activation error and the transaction journal when a damaged manifest
prevents safe rollback. Restore manifest access before explicit recovery rather
than deleting files whose commit state cannot be established.

Current dependency qualification includes both Node graphs and all three Python
lockfiles. Code analysis must cover the exact exported candidate, including the
guided provisioning changes.

### Remaining release decisions

1. **Dependency security.** The prior candidate had unresolved
   `GHSA-fc5q-39xc-vjpf` findings, not returned by the source-cleanup audit.
   December 1 qualification also identified the critical
   `GHSA-ghv9-86vm-4v8m` cross-spawn advisory. The current lockfile selects
   compatible fixed `7.1.2`; qualify that exact installed graph.
   December 7 updates select patched `minimatch@11.0.10` (including the verified
   installed CDK replacement) and transitive Python `filelock@4.3.0`.
   Run a fresh audit on the exact release tree and
   qualify any published fix. Do not infer that an old audit is current or
   waive an advisory because AWS execution passed.
2. **Bundled code and notices.** The pinned CDK matcher repair verifies installed
   replacement bytes. Original npm metadata findings remain visible.
   Review upstream bundles, native-generated dependency graphs and distributor
   notices as applicable. See [dependency remediation](DEPENDENCY-REMEDIATION.md).
3. **Rights and attribution.** Review code ownership, dependency redistribution,
   project disclosure rights and license/copyright attribution. MIT-0 does not
   itself establish rights to publish this code.
4. **Security and release review.** Review provisioning and trust boundaries,
   scan the source to be distributed, and retain the review outcome.
5. **Source distribution.** Share the reviewed source tree. Keep credentials,
   local state, customer files and private material out of the distribution.
6. **Coding-agent access.** Test MCP startup, discovery through the configured
   model and a human approval form in the coding agent your team will use.

[Distribution tests](../tests/architecture/distribution.test.mjs) check package
contents, example configurations and documentation links.

## Operational limits

The [known-limitations register](KNOWN-LIMITATIONS.md) records the separate
curator content-review procedure and the supported GitHub-development/S3-delivery
route. Integrated curator artifact review and direct GitHub delivery are
deferred enhancements. Reviewers must assess these limits; documenting them
does not waive security findings or establish release approval.

The installed host, service ports and validators are trusted. Local recovery
assumes a single writer. Malformed or absent journals fail closed and need
operator inspection. Digest receipts do not provide hostile-host attestation.
This sample is not a shared multi-tenant service.

Installation is not execution proof. Native proof requires an installed trusted
gate and the customer's separately authorized execution environment. Customer
source, raw prompts and traces stay local unless separately approved for
disclosure. Registry approval does not validate source safety.

AWS usage can incur charges. The full partner template creates storage, audit
and reporting resources; the optional native reference also uses inference,
Gateway/Lambda, evaluations and logs. Reference storage is retained on stack
deletion. Review an exact owned-resource inventory and recovery plan before
cleanup; no demo command authorizes deleting shared infrastructure.

Start with [partner setup](PARTNER-SETUP.md), [customer setup](CUSTOMER-SETUP.md)
and [sample usages](SAMPLE-USAGE.md).
