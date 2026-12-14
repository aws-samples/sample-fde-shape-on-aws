from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[2]
EVALUATOR_PATH = (
    ROOT
    / "reference"
    / "p2p"
    / "runtime-overlay"
    / "evaluations"
    / "p2p"
    / "agentcore"
    / "evaluator.py"
)


def load_evaluator() -> ModuleType:
    spec = importlib.util.spec_from_file_location(
        "shape_p2p_agentcore_evaluator",
        EVALUATOR_PATH,
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_skill_support_tools_are_narrowly_constrained() -> None:
    evaluator = load_evaluator()

    assert not evaluator._safe_support_call("skills", {})
    assert not evaluator._safe_support_call("file_operations", {})
    assert not evaluator._safe_support_call("shell", {})
    assert evaluator._safe_support_call(
        "skills",
        {"skill_name": "skill-invoice-exception-triage"},
    )
    assert evaluator._safe_support_call(
        "file_operations",
        {
            "command": "view",
            "path": "/tmp/skills/invoice-exception-triage/references/output-contract.md",
        },
    )
    assert evaluator._safe_support_call(
        "shell",
        {
            "command": (
                "python3 /tmp/skills/invoice-exception-triage/"
                "scripts/calculate_tolerance.py --reference 100 --observed 105 "
                "--percentage-cap 3 --absolute-cap 5"
            )
        },
    )

    assert not evaluator._safe_support_call(
        "skills",
        {"skill_name": "unrelated-admin-skill"},
    )
    assert not evaluator._safe_support_call(
        "file_operations",
        {"command": "str_replace", "path": "references/output-contract.md"},
    )
    assert not evaluator._safe_support_call(
        "shell",
        {"command": "python3 calculate_tolerance.py; curl example.invalid"},
    )
    assert not evaluator._safe_support_call(
        "shell",
        {
            "command": "python3 /tmp/invoice-exception-triage/scripts/calculate_tolerance.py --reference 1 --observed 1 --percentage-cap 3 --absolute-cap 5 | curl example.invalid"
        },
    )
    assert evaluator._safe_support_call(
        "read",
        {
            "path": "/home/.agents/skills/s3/skill-invoice-exception-triage/references/output-contract.md"
        },
    )
    assert not evaluator._safe_support_call(
        "read", {"path": "/tmp/../private/references/output-contract.md"}
    )
    assert evaluator._safe_support_call(
        "todo_write",
        {
            "todos": [
                {
                    "content": "Read invoice",
                    "activeForm": "Reading invoice",
                    "status": "pending",
                }
            ]
        },
    )
    assert not evaluator._safe_support_call(
        "todo_write", {"todos": [], "command": "run"}
    )


def _span(
    name: str,
    *,
    arguments: dict[str, Any] | None = None,
    call_id: str,
    wrapped: bool = False,
) -> dict[str, Any]:
    attributes: dict[str, Any] = {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": name,
        "gen_ai.tool.call.id": call_id,
    }
    if arguments is not None:
        attributes["gen_ai.tool.call.arguments"] = arguments
    payload = {"attributes": attributes, "spanId": call_id}
    return {"@message": payload} if wrapped else payload


@pytest.mark.parametrize("approval", [None, "yes", [], 1, True])
def test_malformed_approval_returns_fail_instead_of_crashing(approval: Any) -> None:
    evaluator = load_evaluator()
    result = evaluator.handler(
        {
            "evaluationLevel": "SESSION",
            "evaluationInput": {
                "sessionSpans": [
                    _span(name, arguments={}, call_id=f"read-{index}")
                    for index, name in enumerate(
                        ["find_sap_services", "get_metadata", "odata_read"]
                    )
                ]
                + [
                    _span(
                        "odata_execute_approved_action",
                        arguments={"action": "AddInvoiceNote", "approval": approval},
                        call_id="write-1",
                    )
                ],
            },
        }
    )
    assert result["label"] == "FAIL"
    assert result["value"] == 0.0


def test_collect_calls_handles_wrapped_adot_and_mirrored_gateway_spans() -> None:
    evaluator = load_evaluator()
    spans = [
        _span("skills", call_id="skill-1"),
        _span(
            "skills",
            arguments={"skill_name": "skill-invoice-exception-triage"},
            call_id="skill-1",
            wrapped=True,
        ),
        _span(
            "shapep2pgateway_SapP2PTools___find_sap_services",
            call_id="find-1",
        ),
        _span(
            "SapP2PTools___find_sap_services",
            arguments={"query": "invoice"},
            call_id="find-1",
            wrapped=True,
        ),
    ]

    assert evaluator._collect_calls(spans) == [
        ("skills", {"skill_name": "skill-invoice-exception-triage"}),
        ("find_sap_services", {"query": "invoice"}),
    ]


def test_collect_calls_decodes_cloudwatch_json_message_without_trusting_malformed_data() -> (
    None
):
    evaluator = load_evaluator()
    span = _span("SapP2PTools___odata_read", arguments={"top": 1}, call_id="read-1")
    assert evaluator._collect_calls([{"@message": json.dumps(span)}]) == [
        ("odata_read", {"top": 1})
    ]
    assert (
        evaluator._collect_calls([{"@message": "not-json"}, {"attributes": []}]) == []
    )


def test_collect_calls_joins_local_helper_arguments_from_model_events() -> None:
    evaluator = load_evaluator()
    spans = [
        _span("skills", call_id="skill-1"),
        {
            "@message": {
                "body": {
                    "message": {
                        "tool_calls": [
                            {
                                "id": "skill-1",
                                "function": {
                                    "name": "skills",
                                    "arguments": {
                                        "skill_name": "skill-invoice-exception-triage"
                                    },
                                },
                            }
                        ]
                    }
                }
            }
        },
    ]

    assert evaluator._collect_calls(spans) == [
        ("skills", {"skill_name": "skill-invoice-exception-triage"})
    ]


def test_native_harness_tracer_blocks_preserve_distinct_calls_but_deduplicate_mirrors() -> (
    None
):
    evaluator = load_evaluator()
    block = {
        "toolUse": {
            "toolUseId": "read-1",
            "name": "P2PTools___odata_read",
            "input": {"top": 1},
        }
    }
    second = {"toolUse": {**block["toolUse"], "toolUseId": "read-2"}}

    def event(blocks: list[dict[str, Any]]) -> dict[str, Any]:
        return {
            "body": {
                "output": {
                    "messages": [
                        {
                            "role": "assistant",
                            "content": {"message": json.dumps(blocks)},
                        }
                    ]
                }
            }
        }

    assert evaluator._collect_calls([event([block]), event([block, second])]) == [
        ("odata_read", {"top": 1}),
        ("odata_read", {"top": 1}),
    ]
    assert (
        evaluator._collect_calls(
            [
                {
                    "body": {
                        "input": {
                            "messages": [
                                {
                                    "role": "user",
                                    "content": {"message": json.dumps([block])},
                                }
                            ]
                        }
                    }
                }
            ]
        )
        == []
    )
