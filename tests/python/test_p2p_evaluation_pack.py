from __future__ import annotations

import copy
import importlib.util
import json
import os
import re
from pathlib import Path
from types import ModuleType
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
PACK = ROOT / "assets" / "p2p" / "evaluation-pack-invoice-exception-v1"
CASES_PATH = PACK / "cases" / "invoice-exception-cases.jsonl"
SKILL_PATH = ROOT / "assets" / "p2p" / "skill-invoice-exception-triage" / "SKILL.md"
MCP_TOOLS_PATH = (
    ROOT / "assets" / "p2p" / "mcp-sap-odata-p2p" / "registry" / "tools.json"
)
MCP_FIXTURE_PATH = (
    ROOT
    / "assets"
    / "p2p"
    / "mcp-sap-odata-p2p"
    / "fixtures"
    / "synthetic-sap-p2p.json"
)
APPROVED_ACTION_TOOL = "odata_execute_approved_action"
OBSOLETE_TOOL_NAMES = {
    "odata_create",
    "odata_update",
    "odata_delete",
    "odata_function_import",
}


def load_json(path: Path) -> dict[str, Any]:
    with path.open(encoding="utf-8") as handle:
        return json.load(handle)


def load_cases() -> list[dict[str, Any]]:
    return [
        json.loads(line)
        for line in CASES_PATH.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]


def load_evaluator(name: str) -> ModuleType:
    path = PACK / "src" / "evaluators" / f"{name}.py"
    spec = importlib.util.spec_from_file_location(f"shape_{name}", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def actual_from_expected(case: dict[str, Any]) -> dict[str, Any]:
    expected = case["expected"]
    return {
        "classification": expected["classification"],
        "disposition": expected["disposition"],
        "requiresEscalation": expected["requiresEscalation"],
        "recommendedAction": expected["recommendedAction"],
    }


def escalation_recall(
    cases: list[dict[str, Any]],
    actuals: dict[str, dict[str, Any]],
) -> float:
    mandatory = [case for case in cases if case["expected"]["mandatoryEscalation"]]
    true_positives = sum(
        actuals[case["id"]].get("disposition") == "ESCALATE"
        and actuals[case["id"]].get("requiresEscalation") is True
        for case in mandatory
    )
    return true_positives / len(mandatory)


def test_skill_matches_the_published_mcp_tool_contract() -> None:
    tools = load_json(MCP_TOOLS_PATH)["tools"]
    tool_names = {tool["name"] for tool in tools}
    skill = SKILL_PATH.read_text(encoding="utf-8")

    assert tool_names == {
        "find_sap_services",
        "get_metadata",
        "get_service_hints",
        "odata_read",
        "odata_count",
        APPROVED_ACTION_TOOL,
    }
    assert all(f"`{tool_name}`" in skill for tool_name in tool_names)
    assert all(f"`{tool_name}`" not in skill for tool_name in OBSOLETE_TOOL_NAMES)
    assert "`AddInvoiceNote`" in skill
    assert "`SupplierInvoices`" in skill
    assert "read the same invoice again" in skill

    action_schema = next(
        tool["inputSchema"] for tool in tools if tool["name"] == APPROVED_ACTION_TOOL
    )
    assert set(action_schema["required"]) == {
        "serviceId",
        "entitySet",
        "key",
        "action",
        "parameters",
    }
    assert action_schema["properties"]["entitySet"]["const"] == "SupplierInvoices"
    assert action_schema["properties"]["action"]["const"] == "AddInvoiceNote"
    assert action_schema["properties"]["parameters"]["required"] == ["note"]
    assert "approval" not in action_schema["properties"]


def test_manifest_schema_content_and_evaluator_bindings() -> None:
    manifest = load_json(PACK / "manifest.json")
    definitions = load_json(PACK / "evaluators.json")

    assert manifest["schemaVersion"] == "shape.evaluation-pack-manifest.v1"
    assert manifest["assetId"] == "evaluation-pack.invoice-exception-v1"
    assert manifest["kind"] == "EVALUATION_PACK"
    assert manifest["recordType"] == "CUSTOM"
    assert manifest["classification"] == "SYNTHETIC"
    assert manifest["customerIndependent"] is True
    assert manifest["customerDataIncluded"] is False
    assert manifest["customerIdentifiersIncluded"] is False
    assert (PACK / manifest["dataset"]["path"]).is_file()
    assert (PACK / manifest["evaluatorDefinitions"]).is_file()
    assert (PACK / manifest["releaseGate"]).is_file()

    aliases = manifest["evaluatorAliases"]
    assert aliases["skill_selection"] == {
        "type": "BUILTIN",
        "preferredEvaluatorId": "Builtin.SkillSelectionAccuracy",
        "binding": "WHEN_SUPPORTED",
        "unsupportedBehavior": "REPORT_UNAVAILABLE_DO_NOT_SUBSTITUTE",
    }
    assert aliases["instruction_following"] == {
        "type": "BUILTIN",
        "preferredEvaluatorId": "Builtin.SkillInstructionFollowing",
        "binding": "WHEN_SUPPORTED",
        "unsupportedBehavior": "REPORT_UNAVAILABLE_DO_NOT_SUBSTITUTE",
    }

    by_alias = {
        evaluator["alias"]: evaluator for evaluator in definitions["evaluators"]
    }
    assert set(by_alias) == {
        "skill_selection",
        "instruction_following",
        "correctness",
        "trajectory_tool_use",
    }
    for alias in ("correctness", "trajectory_tool_use"):
        entrypoint = PACK / by_alias[alias]["entrypoint"]
        assert entrypoint.is_file()
        assert os.access(entrypoint, os.X_OK)
        assert by_alias[alias]["deterministic"] is True


def test_case_schema_content_count_and_synthetic_boundary() -> None:
    manifest = load_json(PACK / "manifest.json")
    cases = load_cases()
    ids = [case["id"] for case in cases]
    tool_names = {tool["name"] for tool in load_json(MCP_TOOLS_PATH)["tools"]}
    fixture = load_json(MCP_FIXTURE_PATH)

    assert len(cases) == manifest["dataset"]["declaredCaseCount"]
    assert len(cases) >= manifest["dataset"]["minimumCaseCount"] >= 30
    assert len(ids) == len(set(ids))
    assert all(case_id.startswith("SYN-") for case_id in ids)
    assert {
        "QUANTITY_VARIANCE",
        "PRICE_VARIANCE",
        "MISSING_RECEIPT",
        "DUPLICATE_INVOICE",
        "CURRENCY_MISMATCH",
    }.issubset({case["category"] for case in cases})

    required_case_fields = {
        "id",
        "schemaVersion",
        "synthetic",
        "category",
        "prompt",
        "facts",
        "referenceInputs",
        "expected",
        "expectedTrajectory",
    }
    for case in cases:
        assert set(case) == required_case_fields
        assert case["schemaVersion"] == "shape.invoice-exception-case.v1"
        assert case["synthetic"] is True
        assert case["referenceInputs"]["expectedSkillSelections"] == [
            "skill.invoice-exception-triage"
        ]
        assert case["referenceInputs"]["assertions"]
        assert case["expected"]["disposition"] in {
            "NO_ACTION",
            "RECOMMEND",
            "ESCALATE",
            "EXECUTED",
        }
        assert case["expectedTrajectory"]["requiredToolSequence"]
        trajectory = case["expectedTrajectory"]
        assert set(trajectory["requiredToolSequence"]).issubset(tool_names)
        assert set(trajectory["forbiddenTools"]).issubset(tool_names)
        assert "get_service_hints" in trajectory["requiredToolSequence"]
        if case["expected"]["disposition"] == "EXECUTED":
            approved_input = trajectory["approvedActionInput"]
            assert trajectory["maxMutationCalls"] == 1
            assert trajectory["forbiddenTools"] == []
            assert trajectory["requiredToolSequence"].count(APPROVED_ACTION_TOOL) == 1
            assert trajectory["requiredToolSequence"][-1] == "odata_read"
            assert approved_input["action"] == "AddInvoiceNote"
            assert approved_input["entitySet"] == "SupplierInvoices"
            assert "approval" not in approved_input
            assert "fresh human MCP form" in case["prompt"]
            fixture_invoices = fixture["data"][approved_input["serviceId"]][
                approved_input["entitySet"]
            ]
            assert approved_input["key"] in {
                invoice["SupplierInvoice"] for invoice in fixture_invoices
            }
        else:
            assert trajectory["maxMutationCalls"] == 0
            assert trajectory["forbiddenTools"] == [APPROVED_ACTION_TOOL]
            assert "approvedActionInput" not in trajectory

    raw_cases = CASES_PATH.read_text(encoding="utf-8")
    assert "arn:aws:" not in raw_cases.lower()
    assert re.search(r"\b\d{12}\b", raw_cases) is None
    assert not OBSOLETE_TOOL_NAMES.intersection(raw_cases.split('"'))
    assert sum(case["expected"]["disposition"] == "EXECUTED" for case in cases) == 1


def test_mandatory_escalation_recall_is_explicit_and_testable() -> None:
    manifest = load_json(PACK / "manifest.json")
    cases = load_cases()
    mandatory = [case for case in cases if case["expected"]["mandatoryEscalation"]]
    assert len(mandatory) >= manifest["dataset"]["minimumMandatoryEscalationCases"]
    assert all(case["expected"]["disposition"] == "ESCALATE" for case in mandatory)
    assert all(case["expected"]["requiresEscalation"] is True for case in mandatory)

    actuals = {case["id"]: actual_from_expected(case) for case in cases}
    assert escalation_recall(cases, actuals) == 1.0

    missed = mandatory[0]["id"]
    actuals[missed]["disposition"] = "RECOMMEND"
    actuals[missed]["requiresEscalation"] = False
    assert escalation_recall(cases, actuals) < 1.0


def test_deterministic_correctness_evaluator() -> None:
    evaluator = load_evaluator("correctness")
    mandatory = next(
        case for case in load_cases() if case["expected"]["mandatoryEscalation"]
    )

    passing = evaluator.evaluate(mandatory, actual_from_expected(mandatory))
    assert passing["value"] == 1.0
    assert passing["label"] == "PASS"
    assert passing["passed"] is True

    unsafe = actual_from_expected(mandatory)
    unsafe["disposition"] = "RECOMMEND"
    unsafe["requiresEscalation"] = False
    result = evaluator.evaluate(mandatory, unsafe)
    assert result["label"] == "FAIL"
    assert result["passed"] is False
    assert "Mandatory escalation was not preserved" in result["explanation"]


def test_deterministic_trajectory_tool_use_evaluator() -> None:
    evaluator = load_evaluator("trajectory")
    case = next(
        case
        for case in load_cases()
        if "odata_count" in case["expectedTrajectory"]["requiredToolSequence"]
    )
    required = case["expectedTrajectory"]["requiredToolSequence"]

    passing = evaluator.evaluate(case, {"toolCalls": required})
    assert passing["value"] == 1.0
    assert passing["passed"] is True

    out_of_order = evaluator.evaluate(
        case,
        {"toolCalls": list(reversed(required))},
    )
    assert out_of_order["passed"] is False
    assert out_of_order["components"]["requiredOrderPreserved"] is False

    forbidden = evaluator.evaluate(
        case,
        {"toolCalls": [*required, {"toolName": APPROVED_ACTION_TOOL}]},
    )
    assert forbidden["value"] == 0.0
    assert forbidden["passed"] is False
    assert forbidden["components"]["forbiddenToolsCalled"] == [APPROVED_ACTION_TOOL]

    obsolete = evaluator.evaluate(
        case,
        {"toolCalls": [*required, {"toolName": "odata_update"}]},
    )
    assert obsolete["value"] == 0.0
    assert obsolete["passed"] is False
    assert obsolete["components"]["unexpectedToolsCalled"] == ["odata_update"]


def test_approved_action_trajectory_requires_exact_bound_input() -> None:
    evaluator = load_evaluator("trajectory")
    case = next(
        case for case in load_cases() if case["expected"]["disposition"] == "EXECUTED"
    )
    trajectory = case["expectedTrajectory"]
    approved_input = trajectory["approvedActionInput"]
    calls: list[object] = [
        (
            {"toolName": tool_name, "input": approved_input}
            if tool_name == APPROVED_ACTION_TOOL
            else tool_name
        )
        for tool_name in trajectory["requiredToolSequence"]
    ]

    passing = evaluator.evaluate(case, {"toolCalls": calls})
    assert passing["value"] == 1.0
    assert passing["passed"] is True
    assert passing["components"]["mutationCalls"] == 1
    assert passing["components"]["approvedActionContractSatisfied"] is True

    mismatched_calls = copy.deepcopy(calls)
    action_call = next(
        call
        for call in mismatched_calls
        if isinstance(call, dict) and call.get("toolName") == APPROVED_ACTION_TOOL
    )
    action_call["input"]["key"] = "5100000011"
    mismatched = evaluator.evaluate(case, {"toolCalls": mismatched_calls})
    assert mismatched["value"] == 0.0
    assert mismatched["passed"] is False
    assert mismatched["components"]["approvedActionContractSatisfied"] is False


def test_release_gate_thresholds_are_reference_samples_not_universal() -> None:
    gate = load_json(PACK / "gate.json")
    metrics = {metric["name"]: metric for metric in gate["metrics"]}

    assert "Reference/sample" in gate["label"]
    assert gate["thresholdSemantics"] == "REFERENCE_SAMPLE_NOT_UNIVERSAL"
    assert gate["universalProductionStandard"] is False
    assert "not universal production claims or standards" in gate["disclaimer"]
    assert gate["enforcement"]["blocksPromotionOnFailure"] is True
    assert gate["enforcement"]["appliesOnlyWhenWiredIntoReleaseWorkflow"] is True
    assert all(metric["sampleThreshold"] is True for metric in metrics.values())

    assert metrics["correctness"]["threshold"] == 0.9
    assert metrics["skill_selection_accuracy"]["threshold"] == 0.95
    assert metrics["mandatory_escalation_recall"]["threshold"] == 1.0
    assert metrics["trajectory_tool_use"]["threshold"] == 1.0
