"""Fail-closed composition boundary for reusable P2P components."""

from collections.abc import Mapping

if __package__:
    from .settings import Settings
else:
    from settings import Settings

REQUIRED_ASSET_REFS = (
    "skill.invoice-exception-triage@1.0.3",
    "mcp.sap-odata-p2p@1.0.3",
    "domain-pack.p2p-v1@1.0.3",
    "evaluation-pack.invoice-exception-v1@1.0.3",
    "policy-pack.p2p-writeback-v1@1.0.3",
    "delivery-guide.partner-fde-harness-steering@1.0.3",
    "decision-record.three-way-match-tolerance@1.0.3",
)


def resolve_invoice_exception(
    payload: Mapping[str, object], settings: Settings
) -> dict[str, object]:
    """Return a deterministic integration request for the configured agent."""
    invoice_reference = payload.get("invoiceReference")
    if not isinstance(invoice_reference, str) or not invoice_reference.strip():
        return {
            "status": "REJECTED",
            "reason": "invoiceReference is required",
            "writebackRequested": False,
        }

    requested_operation = payload.get("operation", "TRIAGE")
    if not isinstance(requested_operation, str) or requested_operation not in (
        "TRIAGE",
        "UPDATE",
    ):
        return {
            "status": "REJECTED",
            "reason": "operation must be TRIAGE or UPDATE",
            "writebackRequested": False,
        }
    if requested_operation == "UPDATE" and not settings.writeback_enabled:
        return {
            "status": "ESCALATE",
            "reason": "writeback is disabled until explicitly enabled by the operator",
            "writebackRequested": False,
        }

    if not settings.is_configured:
        return {
            "status": "CONFIGURATION_REQUIRED",
            "reason": "customer-local model, integration profile, and credential reference are required",
            "requiredAssetRefs": list(REQUIRED_ASSET_REFS),
            "writebackRequested": False,
        }

    return {
        "status": "READY_FOR_CUSTOMER_ADAPTER",
        "invoiceReference": invoice_reference,
        "integrationProfileAlias": settings.sap_profile_alias,
        "requiredAssetRefs": list(REQUIRED_ASSET_REFS),
        "writebackRequested": requested_operation == "UPDATE",
    }
