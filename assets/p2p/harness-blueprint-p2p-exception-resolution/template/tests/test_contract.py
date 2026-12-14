import sys
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if PROJECT_ROOT.name == "tests":
    PROJECT_ROOT = PROJECT_ROOT.parent
APP_ROOT = PROJECT_ROOT / "app" / "P2PExceptionAgent"
sys.path.insert(0, str(APP_ROOT))

from main import SYSTEM_PROMPT, build_agent
from orchestration import REQUIRED_ASSET_REFS, resolve_invoice_exception
from settings import Settings


def test_unconfigured_runtime_fails_closed() -> None:
    settings = Settings(None, None, None, False)

    result = resolve_invoice_exception(
        {"invoiceReference": "synthetic-invoice", "operation": "TRIAGE"},
        settings,
    )

    assert result["status"] == "CONFIGURATION_REQUIRED"
    assert result["writebackRequested"] is False
    assert tuple(result["requiredAssetRefs"]) == REQUIRED_ASSET_REFS


def test_writeback_requires_explicit_enablement() -> None:
    settings = Settings("model", "synthetic-profile", "secret-reference", False)

    result = resolve_invoice_exception(
        {"invoiceReference": "synthetic-invoice", "operation": "UPDATE"},
        settings,
    )

    assert result == {
        "status": "ESCALATE",
        "reason": "writeback is disabled until explicitly enabled by the operator",
        "writebackRequested": False,
    }


@pytest.mark.parametrize("writeback_enabled", [False, True])
@pytest.mark.parametrize("operation", ["TRIAG", "DELETE", "", None, False, 0, [], {}])
def test_unknown_operations_are_rejected(
    operation: object, writeback_enabled: bool
) -> None:
    settings = Settings(
        "model", "synthetic-profile", "secret-reference", writeback_enabled
    )

    result = resolve_invoice_exception(
        {"invoiceReference": "synthetic-invoice", "operation": operation},
        settings,
    )

    assert result == {
        "status": "REJECTED",
        "reason": "operation must be TRIAGE or UPDATE",
        "writebackRequested": False,
    }


@pytest.mark.parametrize(
    ("operation_fields", "writeback_requested"),
    [
        ({}, False),
        ({"operation": "TRIAGE"}, False),
        ({"operation": "UPDATE"}, True),
    ],
)
def test_supported_operations_preserve_explicit_writeback_intent(
    operation_fields: dict[str, object], writeback_requested: bool
) -> None:
    settings = Settings("model", "synthetic-profile", "secret-reference", True)

    result = resolve_invoice_exception(
        {"invoiceReference": "synthetic-invoice", **operation_fields}, settings
    )

    assert result["status"] == "READY_FOR_CUSTOMER_ADAPTER"
    assert result["writebackRequested"] is writeback_requested


def test_strands_assembly_receives_selected_model_and_tools() -> None:
    captured = {}

    def factory(**kwargs):
        captured.update(kwargs)
        return object()

    model = object()
    tools = [object(), object()]
    build_agent(model, tools, agent_factory=factory)

    assert captured["model"] is model
    assert captured["tools"] is tools
    assert captured["system_prompt"] == SYSTEM_PROMPT
