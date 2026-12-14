# Dependency remediation and clean installation

Updated December 7, 2026. This documents technical remediation, not a security waiver,
legal approval or AWS Samples publication clearance.

## December 7: fresh-audit dependency updates

A scheduled dependency audit found new advisories in the locked graph. A lockfile makes
installation repeatable; it does not freeze the vulnerability database.

The direct `minimatch` pin is now `11.0.10`, the first patched release for
`GHSA-3924-r96c-gp9w`, published December 4. The exact installed CDK replacement
also moves to `11.0.10`. The original CDK bundle's metadata now reports both
`GHSA-g3hv-75wg-m249` and `GHSA-c859-jr93-m5j4`; both are fixed in the verified
replacement bytes. The gate matches only that exact pair, location, ranges and
severity after byte verification. Unexpected findings still block qualification.
It does not suppress the new advisory on an actual `11.0.9` installation.

The root Python lock updates only transitive `filelock` from `4.2.10` to
`4.3.0`, the first version fixing all filelock findings reported by that audit.
This dependency comes through the development audit tooling. The application,
AWS SDK, AgentCore CLI and CDK versions are unchanged.

Before releasing, run the complete `npm run verify` with
fresh locked installations, including its live dependency scan. Then check the
hosted result for the exact pushed commit. CI now also runs daily, while
Dependabot continues weekly update checks. Scheduled checks detect drift; they
do not automatically merge upgrades or guarantee that tomorrow's audit is clean.
If a new advisory appears, qualify a published fix instead of skipping the gate.

Authoritative records:

- `https://github.com/advisories/GHSA-3924-r96c-gp9w`
- `https://github.com/advisories/GHSA-c859-jr93-m5j4`
- `https://registry.npmjs.org/minimatch/11.0.10`
- `https://pypi.org/pypi/filelock/4.2.10/json`
- `https://pypi.org/pypi/filelock/4.3.0/json`

## December 1: supported-runtime type definitions

The development type definitions previously targeted Node 26, although SHAPE
supports Node 22 and 24. The exact `@types/node@22.20.7` pin now
matches the lowest supported runtime major. This is a build-time compatibility
fix, not a new runtime vulnerability or a change to supported runtimes.

A regression test binds the declared and locked type version to the minimum
Node major in `engines.node`. Clean installation, compilation and the full
qualification must pass on both supported runtime majors.

## December 1: cross-spawn security update

Fresh release qualification identified `GHSA-ghv9-86vm-4v8m`
(`CVE-2026-137199`), a critical Windows batch-command injection issue affecting
the locked `cross-spawn@7.0.6`. The advisory was published December 1, after the
November qualification. It affects applications that pass untrusted arguments
to commands run through `cmd.exe`; the advisory does not identify other
platforms as affected.

The official advisory identifies `7.1.0` as the first fixed 7.x version. The
lockfile now resolves the compatible stable `7.1.2`, including its official npm
tarball URL and integrity digest. The existing AgentCore CLI, CDK asset tooling
and MCP SDK dependency ranges permit this version. No override, advisory
suppression, parent-package upgrade or source-code patch is needed.

Use an ordinary `npm ci` with install scripts enabled, then rerun all release
gates on the exact candidate. macOS qualification does not constitute Windows
execution testing. The existing CDK bundled-matcher repair remains separately
enforced below.

Authoritative records:

- `https://github.com/advisories/GHSA-ghv9-86vm-4v8m`
- `https://registry.npmjs.org/cross-spawn/7.1.2`

## November 19 source-cleanup audit

Fresh qualification with the locked dependencies reports no unresolved Node,
Python or native-evaluator Python findings. The earlier picomatch advisory is
not returned by this npm audit response. This work did not change dependency
versions, apply a picomatch patch, suppress an advisory or waive a gate.
Do not describe this observation as proof of a newly published upstream fix.
Repeat audits and review the exact release graph and bundled-code scope.

The two CDK tarball metadata findings still appeared at that checkpoint. The
gate accepted only the byte-verified installed minimatch replacement. See the
December 7 update and current installed-byte mechanism below.

## Historical November 17 blocker: picomatch

The November 17 workflow qualification found a newly reviewed high-severity
advisory, `GHSA-fc5q-39xc-vjpf` / `CVE-2026-112366`: repeated single-branch
extglobs can cause excessive regular-expression processing. That npm audit
reported an affected range of `<=4.0.7`, including both installed `4.0.7` and
the separate `2.3.2` required by `micromatch`.

At this qualification, the official advisory has no patched version and the
official npm registry has no published `4.0.8`. An unmerged upstream pull
request is not a qualified security fix. A global major-version override,
forced dependency downgrade or advisory waiver is not used.

That audit reported 12 high-severity package entries through these dependency
chains; that is not evidence of 12 independent vulnerabilities. The two
previous moderate CDK metadata entries remain separately resolved only by
the exact installed-byte repair below. Python audits remain clean.

`npm run verify` deliberately failed that qualification's dependency gate.
Passing functional/AWS tests did not remove the finding. Recheck the official
advisory and published package versions when preparing the release candidate.

### November 18 recheck and handling

At that recheck, the official npm registry listed `4.0.7` as the latest release
and had no published `4.0.8`. GitHub's advisory API reported `first_patched_version:
null`; its referenced upstream pull request 194 was open and unmerged.
There is no qualified published replacement to apply at this checkpoint.

The installed dependency tree brings picomatch in through the AgentCore/CDK
toolchain, Vitest/Vite and Secretlint; micromatch brings the separate `2.3.2`
copy. Inspection found no direct picomatch dependency or import in SHAPE's
core or MCP packages. That narrows the identified entry points, but does not
clear the full installed graph or establish every runtime exposure.

The reported issue is regular-expression denial of service from specially
crafted glob patterns, not evidence of credential theft or a defect in AWS
Registry permissions. Private code preservation and functional testing can
proceeded, but the audit remained enforced and those CI Node jobs were expected to
exit nonzero at that gate. No suppression, forced downgrade, unmerged patch
or security waiver is used. Apply a safe published fix and requalify the
complete graph when one becomes available.

Authoritative records checked:

- GitHub advisory `GHSA-fc5q-39xc-vjpf`, updated November 17.
- Official npm version metadata for `picomatch`.
- Upstream `micromatch/picomatch` pull request 194.

## Fresh-checkout CLI fix

The first hosted run for `6d1fbbc` passed 402 of 403 tests on both Node versions.
The CLI process failed because `node_modules/.bin/shape` did not exist. The local
checkout already had that link, so its passing result missed the installation
defect.

The CLI workspace now runs `tsc -b` in its `prepare` lifecycle. npm runs workspace
preparation before linking the binary. A normal locked installation therefore
compiles the actual entry point and creates an executable `shape`. The interface
test now launches that executable directly, rather than passing its path to Node.
Hosted CI explicitly checks the executable immediately after `npm ci`.

Use the declared Node/npm versions and ordinary `npm ci`. Do not use
`--ignore-scripts` for an operational installation. Four test workers bound
contention without skipping any tests.

## AgentCore dependency graph

The native CLI remains `@aws/agentcore@1.0.3`; the December 9 candidate updates
CDK to `2.278.0` in both the root and portable customer fixture.
No native project-format downgrade, forced peer bypass or CDK downgrade is used.

The root overrides select `@ag-ui/core@1.0.4`, which uses optional schema imports
instead of requiring the vulnerable Zod 3 dependency, and the
`@opentelemetry/otlp-transformer@0.221.0` family using fixed OpenTelemetry 2.10.
The native CLI's noninteractive command tree, scaffolding and reference workflow
must still be qualified. The AG-UI 1.0 schema subpath is not a promise of
compatibility for a partner application written against earlier AG-UI schemas.
SHAPE's public core/CLI/MCP contracts do not depend on that package.

Upstream Inspector ships prebuilt browser assets. This change does not rebuild
or attest their embedded third-party code, qualify the Inspector UI or certify
every native project generated outside this repository. Public release review
must include relevant distributor notices and bundled-code scope.

## CDK's bundled minimatch

The pinned CDK tarball contains `minimatch@11.0.9`, affected by the low-severity
`GHSA-3924-r96c-gp9w`. npm does not apply a normal override to this bundle.
Downgrading CDK would remove the qualified current Registry/Harness constructs.

The root and portable fixture install hooks replace only
`node_modules/aws-cdk-lib/node_modules/minimatch` with the official, separately
locked `minimatch@11.0.10` package already installed by npm. It verifies the
CDK/version pins and exact original and replacement file-tree digests, stages
the replacement, and restores the original if verification fails. It does not
patch CDK service code, rewrite upstream version metadata or change the
CloudFormation schema. Re-running the hook is idempotent.

| Item                           | Value                                                              |
| ------------------------------ | ------------------------------------------------------------------ |
| CDK pin                        | `2.278.0`                                                          |
| Original bundled matcher       | `11.0.9`                                                           |
| Actually installed replacement | `11.0.10`                                                          |
| Original tree SHA-256          | `b30627644b8e740f94fb8e87bbc0f0df4a235ff0635c92fce9a5c5676fca6ddf` |
| Replacement tree SHA-256       | `17c176ecb58aaa7f4f93383f308dfe74c6f477aab27fd80c03517399151b5603` |

The upstream tarball and its lockfile metadata are intentionally unchanged.
Consequently plain `npm audit` still reports the original matcher and its CDK
parent as two low-severity package findings for this one advisory. These original results
are retained in `npm run scan:dependencies`.

The repository's security gate resolves only those exact findings after verifying
every installed replacement file and CDK's actual module resolution. It fails
when the hook is skipped, any installed byte changes, another location/advisory
appears, the range/severity changes or an audit cannot complete. Python and
native-evaluator and Gateway Python audits must also pass. This is an installed-code repair,
not acceptance of vulnerable code or a blanket advisory exclusion.

Keep this narrowly scoped replacement until an upstream stable CDK release
ships the fixed matcher. A changed CDK, matcher or advisory pin deliberately
requires requalification. Dependency updates must not silently remove the fix.

The fixture uses the same canonical repair implementation, copied with the
fixture by its history manifest; it is not dependent on a parent checkout.
The newer CDK bundle also replaces the previously flagged fixture
`brace-expansion@5.0.9`. Dependency reports enumerate all five shipped lockfiles.
Install the fixture with `npm ci --prefix infra/customer-fixture/repository`
before running the complete scan. Missing installation or failed verification
blocks the gate rather than silently omitting this graph.

## Offered MIT license option

`case@1.6.3` declares `(MIT OR GPL-3.0-or-later)` and distributes MIT terms.
This repository explicitly selects the offered MIT option for that exact
version/location/expression and retains the full copyright/permission notice in
`licenses/third-party/case-1.6.3-MIT.txt`.

The license gate verifies both distributed and retained terms against
SHA-256 `7173c5947f65ee39fd058f362cd05197b3cbf4cfeb9c7c67f80e75521b7183dd`.
The inventory retains the original expression and records the selected option.
A changed notice/version/location, GPL-only package, AND expression or unknown
license does not inherit this selection.

This resolves the specific inventory ambiguity. It does not approve the
project's IP disclosure, public Git history, all bundled upstream notices or
AWS Samples submission.

## Evidence boundary

Use clean-checkout qualification and hosted CI for the exact candidate commit.
Verify AWS invocation in the intended account and Region with the installed revision.
