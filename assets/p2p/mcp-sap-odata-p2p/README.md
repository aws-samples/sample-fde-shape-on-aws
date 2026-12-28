# SAP OData-shaped P2P MCP asset

> This is sample code, for non-production usage. You should work with your security and legal teams to meet your organizational security, regulatory and compliance requirements before deployment.

This M5 asset is a real Model Context Protocol server built with
`@modelcontextprotocol/sdk` 1.32.2 and Zod 4.6.6. It runs over stdio and exposes
a stable adapter contract that can be implemented later by a customer-local
SAP S/4HANA OData client.

The checked-in profile is entirely synthetic. It contains no customer records,
identifiers, endpoints, credentials, prompts, traces, or private SAP evidence.
It does not claim live SAP connectivity.

## Tool surface

Read-only tools:

- `find_sap_services`
- `get_metadata`
- `get_service_hints`
- `odata_read`
- `odata_count`

Controlled write:

- `odata_execute_approved_action` supports only `AddInvoiceNote` on one
  `SupplierInvoices` record.

The write takes only the service, invoice key, action and note. The server asks
the trusted MCP client for fresh human form approval containing that exact
request. It generates a receipt only after acceptance; a model-supplied
`approval` object is rejected. Decline, cancellation, unsupported clients,
changed requests and approval later than 60 seconds deny mutation. A live
implementation must also enforce customer-owned authorization and auditing.

There is no delete tool, generic update tool, supplier-master write, or bank,
beneficiary, payment-account, or remittance-destination field.

## Run over stdio

From the sample directory, install and run the compiled server with
`npm install`, `npm run build`, and `npm start`.

From the repository root:

```bash
node --experimental-strip-types assets/p2p/mcp-sap-odata-p2p/server.ts
```

`stdio-client.json` contains the equivalent client launch configuration. Node
22.23.2 and Node 24 can execute this erasable TypeScript entry point directly.
The server writes MCP protocol messages to stdout and no application logging to
that stream.

## Adapter boundary

`SapODataP2PAdapter` defines discovery, metadata, hints, bounded reads, counts,
and one approved action. `SyntheticSapODataP2PAdapter` implements the contract
from `fixtures/synthetic-sap-p2p.json`. Mutations persist only in the running
process's memory; restarting resets them. They are not durable SAP writes.

A later live adapter must:

1. preserve the exported request and response contract;
2. map configured service and entity aliases to customer-approved SAP services;
3. authenticate and authorize inside the customer boundary;
4. enforce field allowlists and pagination;
5. obtain fresh human approval through the trusted client, not tool arguments;
6. re-read the target before and after a write; and
7. keep endpoints, credentials, records, and audit evidence customer-local.

The structured filters are intentionally narrower than arbitrary OData query
text. This makes field validation and fixture/live parity deterministic.

## Agent Registry descriptor sources

`registry/server.json` is the native MCP server descriptor payload.
`registry/tools.json` is the native MCP tools descriptor payload.
`registry/native-descriptor.json` records the AWS Agent Registry descriptor
schema versions and the deterministic serialization rule.

For inline publication, read and `JSON.stringify` the two payload files into
`McpServerDescriptor.data` and
`McpServerDescriptor.additionalData.tools.data`. Stdio launch command and
arguments remain client-local configuration and are not placed in the Registry
descriptor.

## Validation

Run:

```bash
npx vitest run tests/p2p/mcp-sap-odata-p2p.test.ts
```

The focused tests verify SDK tool registration, native descriptor parity,
synthetic adapter filtering/counting, approval binding, mutation verification,
the absence of delete and bank-detail tools, and an actual spawned stdio MCP
session.

## Known limitations

- The fixture is SAP-shaped, not generated from a live S/4HANA metadata
  document.
- Structured filters cover six scalar comparison operators and do not expose
  arbitrary OData expressions, expansions, batches, or function imports.
- `AddInvoiceNote` demonstrates the approval boundary but does not prove
  customer authorization, SAP business rules, locking, or transactional
  behavior.
- Live SAP connectivity and private-environment validation remain later
  milestones.
