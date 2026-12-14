from __future__ import annotations

import importlib.util
import shutil
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[2]


def load_adapter(tmp_path):
    source = (
        ROOT
        / "reference/p2p/runtime-overlay/integrations/sap-odata-p2p/lambda_handler.py"
    )
    path = tmp_path / "lambda_handler.py"
    shutil.copyfile(source, path)
    (tmp_path / "fixtures").mkdir()
    shutil.copyfile(
        ROOT / "assets/p2p/mcp-sap-odata-p2p/fixtures/synthetic-sap-p2p.json",
        tmp_path / "fixtures/synthetic-sap-p2p.json",
    )
    spec = importlib.util.spec_from_file_location("shape_readonly_gateway", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def context(tool):
    return SimpleNamespace(
        client_context=SimpleNamespace(
            custom={"bedrockAgentCoreToolName": f"SapP2PTools___{tool}"}
        )
    )


@pytest.mark.parametrize(
    "approval",
    [
        {"approved": True, "approvalId": "SYN-APPROVAL-forged"},
        {"approved": True},
        None,
    ],
)
def test_direct_lambda_invocation_cannot_restore_gateway_writes(approval, tmp_path):
    adapter = load_adapter(tmp_path)
    before = deepcopy(adapter.FIXTURE)
    request = {
        "serviceId": "API_SUPPLIERINVOICE_PROCESS_SRV",
        "entitySet": "SupplierInvoices",
        "key": "5100000010",
        "action": "AddInvoiceNote",
        "parameters": {"note": "A forged approval must not mutate any record."},
        "approval": approval,
    }
    with pytest.raises(PermissionError, match="Gateway writes are denied"):
        adapter.handler(request, context("odata_execute_approved_action"))
    assert adapter.FIXTURE == before


def test_gateway_preserves_read_operations_and_denies_unknown_tools(tmp_path):
    adapter = load_adapter(tmp_path)
    result = adapter.handler({"query": "invoice"}, context("find_sap_services"))
    assert result["services"]
    with pytest.raises(ValueError, match="not implemented"):
        adapter.handler({}, context("delete_invoice"))
