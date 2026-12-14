# SHAPE documentation

SHAPE helps a partner preserve reusable delivery assets and the decisions behind
them, then bring reviewed versions into a customer's project. Start with the page
for your task. The same core workflows support CLI, TypeScript API and MCP.

| Page                                      | What it answers                                                                          |
| ----------------------------------------- | ---------------------------------------------------------------------------------------- |
| [Get started](INSTALLATION.md)            | Install, create a one-account or partner/customer environment, then use both MCP servers |
| [Command reference](COMMAND-REFERENCE.md) | Which CLI commands, API operations and MCP tools exist?                                  |
| [AWS architecture](AWS-ARCHITECTURE.md)   | What runs where, which AWS services are used, and what crosses each boundary?            |
| [Data flows](DATA-FLOWS.md)               | What happens in publishing/curation and discovery/activation, in order?                  |
| [Inside a SHAPE asset](ASSET-ANATOMY.md)  | What travels with the code, and what does SHAPE add to Registry?                         |
| [Partner side](PARTNER-SETUP.md)          | How do we create the catalog, publish, review, approve and share it?                     |
| [Customer side](CUSTOMER-SETUP.md)        | How do we authorize access, connect the coding agent and reuse assets?                   |
| [Sample usages](SAMPLE-USAGE.md)          | What can a builder ask for, and how can a partner extend the sample?                     |

The [starter walkthrough](../demo/README.md) leads to guided setup, example
assets and the first useful coding-agent prompts.

## Deeper references

- [Advanced installation](ADVANCED-INSTALLATION.md): existing resources, administrator settings and runtime overrides.
- [IAM and RAM, step by step](CROSS-ACCOUNT-ACCESS.md): exact responsibilities,
  permission examples, profiles, verification and revocation.
- [Workflow contracts](WORKFLOWS.md): inputs, service adapters and approval boundaries.
- [Known limitations](KNOWN-LIMITATIONS.md): GitHub development versus artifact
  delivery, manual curator content review and deferred enhancements.
- [Partner extension](PARTNER-ADOPTION.md): add an asset, runtime or validator.
- [Customer trust boundary](CUSTOMER-TRUST-BOUNDARY.md): allowed disclosure and local evidence.
- [Native execution](NATIVE-REFERENCE.md): optional AgentCore deployment and proof.
- [Compatibility](COMPATIBILITY.md), [security](../SECURITY.md) and
  [release readiness](RELEASE-READINESS.md): supported tooling and qualification limits.

Credentials, actual account configuration, customer files and `.shape` state belong
outside Git.
