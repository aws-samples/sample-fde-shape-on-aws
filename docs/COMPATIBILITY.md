# Compatibility Baseline

Dependency baseline updated December 9, 2026. Lockfiles are authoritative. Qualification below
distinguishes a local build from fresh AWS execution.

| Surface                |      Pin | Decision                                                 |
| ---------------------- | -------: | -------------------------------------------------------- |
| Node.js                |  22.23.2 | Baseline supported by the CLI and current test tooling   |
| Python                 |     3.12 | Matches Harness export and reference-agent target        |
| AgentCore CLI          |    1.0.3 | Locked dependency; version-2 projects and Harness YAML   |
| AWS CDK                |  2.278.0 | Stable Registry and Harness L1 constructs                |
| AWS SDK for JavaScript | 3.1136.0 | Registry and AgentCore clients                           |
| TypeScript             |    5.9.3 | Supported peer of the pinned native CLI; strict compiler |
| MCP TypeScript SDK     |   1.32.2 | MCP server surface                                       |
| AgentCore Python       |   1.23.1 | Python SDK smoke test                                    |
| Strands Agents Python  |   1.65.0 | Compatible MCP 2.3.0 dependency; Python reference target |
| Strands Agents TS      |   1.19.0 | Verified package surface; optional runtime target        |

## Verified AWS boundaries

- AWS Agent Registry supports authored `AGENT`, `MCP`, `SKILL`, and `CUSTOM`
  records.
- CDK exposes stable `CfnRegistry` and `CfnRegistryRecord` resources. No
  official Registry L2 exists.
- Stable CDK exposes `CfnHarness`. The AgentCore alpha module is optional and
  does not supply a Harness or Registry L2.
- Stable `aws-cdk-lib@2.278.0` bundles stable
  `@aws/cloudformation-validate@1.14.0`. The former beta exception is removed.
  Rolldown's optional WASM fallback pins `@emnapi/core` and `@emnapi/runtime`
  `2.0.0-beta.2`. Supported macOS/Linux qualification uses native bindings.
  `check:prereleases` allows only these exact, development-only, optional pins;
  it rejects changed versions, changed scope and additional prereleases. The
  WASM fallback is not a qualified runtime target; no ABI-breaking override is used.
- Harness export produces editable Python 3.12+ Strands code. Export is
  optional and writes an `EXPORT_NOTES.md` file that must be reviewed.
- The Strands Harness repository publishes the Python `strands-agents` and
  TypeScript `@strands-agents/sdk` packages. SHAPE treats them as code-owned
  runtime targets and does not wrap their agent loop.
- Registry evaluation-pack records require an explicit adapter to AgentCore
  Evaluations. Registry does not automatically wire them into Optimization.
- Agent Toolkit skills use ordinary skill directories and support coding-agent
  project paths. SHAPE follows compatible `SKILL.md` conventions but does not
  adopt Agent Toolkit as a runtime dependency.
- The Toolkit skill guide and official Blueprint repository purposes were
  refreshed on November 15. Their builder/platform roles do not require an
  additional dependency for this reference. Neither Toolkit integration nor
  Blueprint deployment is claimed as qualified. Revisit when a concrete
  partner/customer integration requires it.

## Primary sources

- https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/agentcore-cli-reference.html
- https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-export.html
- https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/registry-supported-record-types.html
- https://docs.aws.amazon.com/cdk/api/v2/docs/aws-cdk-lib.aws_agentregistry-readme.html
- https://github.com/aws/agentcore-cli
- https://github.com/aws/agent-toolkit-for-aws
- https://github.com/aws/aws-cdk
- https://github.com/aws/aws-sdk-js-v3
- https://github.com/strands-agents/harness-sdk
- https://www.npmjs.com/package/@aws/agentcore
- https://pypi.org/project/bedrock-agentcore/
- https://pypi.org/project/strands-agents/

## Qualification and migration

- Use Node 22 or 24, not the ambient Node 26. Install with the repository's
  declared npm version and `npm ci`; use `uv sync --locked` for Python.
  Before running the complete dependency gate, also run
  `npm ci --prefix infra/customer-fixture/repository`: that portable fixture
  has its own lockfile and verified install hook. CI audits both Node graphs
  and all three Python lockfiles.
- `smoke:agentcore` checks the installed pinned CLI's command tree and fresh
  version-2 scaffolding. `smoke:agentcore-build` additionally packages the
  Strands runtime and managed P2P reference without cloud deployment.
- Native reference writers require a version-2 project and write `harness.yaml`.
  Existing v0 customer projects must use the official `agentcore migrate`
  procedure, including its Git/CDK prerequisites. Changing `version: 1` to `2`
  manually is unsupported. Historical customer fixtures are intentionally not
  relabeled as fresh native projects.
- Native invocation uses `invoke --harness ... --prompt ...`; evaluation uses
  `eval ondemand evaluate`; the policy negative control uses Gateway JSON-RPC.
  An actual live run is required before claiming these work in an AWS account.
- The local recording scenario is `LOCAL_DETERMINISTIC`, not an AWS/model
  invocation. Retained v1 operator attestations are not upgraded to v2 verified
  proof. Use the installed live gate adapter for fresh native proof.
- Dependency audit findings are a release gate. This compatibility baseline is
  not a security waiver or AWS Samples approval.

## November 17 clean-install and dependency qualification

The native CLI/CDK pins and public SHAPE contracts are unchanged. A source-only
Node 24 checkout now prepares and launches the installed CLI during ordinary
`npm ci`; all 11 qualification gates pass there and on Node 22, with 419
JavaScript tests and 54 Python tests. Hosted CI must independently pass on the
exact candidate commit.

Root overrides update the CLI's AG-UI/OpenTelemetry dependency graph. A narrowly
scoped install hook replaces CDK's original bundled matcher with the locked
official fixed package and verifies every installed byte and module resolution.
The original tarball audit findings remain reported; new findings are not waived.
See [DEPENDENCY-REMEDIATION.md](DEPENDENCY-REMEDIATION.md) for the pins, negative
controls, license selection and unqualified upstream browser/generated-project
scope.

The November 17 counts above describe that historical candidate, not the
December candidate. Native write requests now use an AgentCore inline-function
handoff to a trusted customer-side MCP client. Gateway remains read-only;
see [native execution](NATIVE-REFERENCE.md) for consent and persistence boundaries.
