# Invoice Exception Evaluation Pack

> This is sample code, for non-production usage. You should work with your security and legal teams to meet your organizational security, regulatory and compliance requirements before deployment.

This customer-independent pack evaluates synthetic procure-to-pay invoice
exception triage. It contains no customer data, identifiers, endpoints, traces,
or policy values.

`manifest.json` is the pack entry point. It binds the preferred AgentCore
built-in evaluator aliases when those evaluator IDs are supported by the
execution environment. An adapter must report an unavailable built-in; it must
not silently substitute another evaluator.

The custom evaluators require only the Python standard library. The trajectory
evaluator recognizes exactly the MCP tools published by `mcp.sap-odata-p2p`,
counts `odata_execute_approved_action` as the sole controlled write, and checks
the exact `AddInvoiceNote` approval binding when that action is expected.

```bash
python assets/p2p/evaluation-pack-invoice-exception-v1/src/evaluators/correctness.py \
  --input evaluation-input.json
python assets/p2p/evaluation-pack-invoice-exception-v1/src/evaluators/trajectory.py \
  --input evaluation-input.json
```

Each input file has this shape:

```json
{
  "case": {
    "expected": {},
    "expectedTrajectory": {}
  },
  "actual": {
    "classification": "WITHIN_TOLERANCE",
    "disposition": "NO_ACTION",
    "requiresEscalation": false,
    "recommendedAction": "leave_unchanged",
    "toolCalls": [
      "find_sap_services",
      "get_metadata",
      "get_service_hints",
      "odata_read"
    ]
  }
}
```

The thresholds in `gate.json` are reference/sample thresholds for this
demonstration. They are not universal production standards. Teams must validate
and approve thresholds for their own risks, controls, data, and release process.
