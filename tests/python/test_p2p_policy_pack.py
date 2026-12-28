"""Supplemental artifact validation for the P2P Cedar policy pack.

The TypeScript M5 evidence suite executes the official Cedar parser, validator,
and authorizer. This Python suite keeps independent checks for JSON, artifact
integrity, policy structure, schema coverage, and authorization-case coverage.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest

REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
PACK_ROOT = REPOSITORY_ROOT / "assets" / "p2p" / "policy-pack-p2p-writeback-v1"

ACTION_GROUPS = {
    "LOW_RISK_READ": "LowRiskReadActions",
    "CONTROLLED_WRITE": "ControlledWriteActions",
    "BANK_DETAIL_CHANGE": "BankDetailChangeActions",
    "DELETE": "DeleteActions",
}
CONTROLLED_WRITES = {
    "AddInvoiceNote": ("Invoice", "InvoiceApproval"),
    "UpdateInvoiceException": ("Invoice", "InvoiceApproval"),
    "SubmitInvoiceForReview": ("Invoice", "InvoiceApproval"),
    "AcknowledgeGoodsReceiptVariance": (
        "GoodsReceipt",
        "GoodsReceiptApproval",
    ),
}


def load_json(name: str) -> Any:
    with (PACK_ROOT / name).open(encoding="utf-8") as file:
        return json.load(file)


def action_group(action: dict[str, Any]) -> str | None:
    memberships = action.get("memberOf", [])
    assert len(memberships) <= 1
    return memberships[0]["id"] if memberships else None


def entity_key(reference: dict[str, str]) -> tuple[str, str]:
    return reference["type"], reference["id"]


def nested_entity_references(value: Any) -> list[dict[str, str]]:
    if isinstance(value, dict):
        references = []
        if set(value) == {"__entity"}:
            references.append(value["__entity"])
        for child in value.values():
            references.extend(nested_entity_references(child))
        return references
    if isinstance(value, list):
        references = []
        for child in value:
            references.extend(nested_entity_references(child))
        return references
    return []


def test_pack_contains_expected_customer_independent_files() -> None:
    assert {path.name for path in PACK_ROOT.iterdir() if path.is_file()} == {
        "README.md",
        "asset-template.json",
        "authorization-tests.json",
        "entities.json",
        "policies.cedar",
        "schema.json",
    }

    for name in (
        "asset-template.json",
        "authorization-tests.json",
        "entities.json",
        "schema.json",
    ):
        assert load_json(name) is not None


def test_asset_template_defers_digest_to_immutable_publication() -> None:
    metadata = load_json("asset-template.json")

    assert metadata["source"] == {
        "license": "MIT-0",
        "provenance": "ORIGINAL",
    }
    assert not (PACK_ROOT / "artifact-manifest.json").exists()
    assert not (PACK_ROOT / "metadata.json").exists()


def test_metadata_declares_boundary_compatibility_and_limitations() -> None:
    metadata = load_json("asset-template.json")

    assert metadata["schemaVersion"] == "shape.asset.v1"
    assert metadata["kind"] == "POLICY_PACK"
    assert metadata["recordType"] == "CUSTOM"
    assert metadata["version"] == "1.0.3"
    assert metadata["publicationState"] == "PUBLISHED"
    assert metadata["dataBoundary"] == {
        "customerDataIncluded": False,
        "customerIdentifiersIncluded": False,
        "sanitizedForReuse": True,
    }
    assert metadata["applicability"]["compatibleTargets"]
    assert metadata["proof"]["enforcement"] == "GATED"
    assert len(metadata["proof"]["knownLimitations"]) >= 2
    assert any(
        "Cedar parsing" in limitation
        for limitation in metadata["proof"]["knownLimitations"]
    )
    assert any(
        "customer integration" in limitation
        for limitation in metadata["proof"]["knownLimitations"]
    )


def test_schema_partitions_every_requestable_action() -> None:
    schema = load_json("schema.json")["ShapeP2P"]
    actions = schema["actions"]
    group_names = set(ACTION_GROUPS.values())

    for group_name in group_names:
        applies_to = actions[group_name]["appliesTo"]
        assert applies_to["principalTypes"] == []
        assert applies_to["resourceTypes"] == []

    requestable_actions = {
        name: action for name, action in actions.items() if name not in group_names
    }
    assert requestable_actions
    assert all(
        action_group(action) in group_names for action in requestable_actions.values()
    )

    actions_by_group = {
        group_name: {
            name
            for name, action in requestable_actions.items()
            if action_group(action) == group_name
        }
        for group_name in group_names
    }
    assert actions_by_group["LowRiskReadActions"] == {
        "GetSupplier",
        "GetInvoice",
        "ListInvoices",
        "GetPurchaseOrder",
        "GetGoodsReceipt",
        "ListInvoiceExceptions",
    }
    assert actions_by_group["ControlledWriteActions"] == set(CONTROLLED_WRITES)
    assert actions_by_group["BankDetailChangeActions"] == {
        "ChangeSupplierBankDetails",
        "ReplaceSupplierBankAccount",
    }
    assert actions_by_group["DeleteActions"] == {
        "DeleteSupplier",
        "DeleteInvoice",
        "DeletePurchaseOrder",
        "DeleteGoodsReceipt",
    }


@pytest.mark.parametrize(
    ("action_name", "resource_type", "approval_type"),
    [
        (action_name, resource_type, approval_type)
        for action_name, (resource_type, approval_type) in sorted(
            CONTROLLED_WRITES.items()
        )
    ],
)
def test_controlled_write_schema_requires_explicit_approval_context(
    action_name: str,
    resource_type: str,
    approval_type: str,
) -> None:
    action = load_json("schema.json")["ShapeP2P"]["actions"][action_name]
    applies_to = action["appliesTo"]

    assert applies_to["principalTypes"] == ["Workload"]
    assert applies_to["resourceTypes"] == [resource_type]
    approval = applies_to["context"]["attributes"]["approval"]
    assert approval == {"type": approval_type, "required": False}


def test_cedar_text_contains_required_policy_structure() -> None:
    policy = (PACK_ROOT / "policies.cedar").read_text(encoding="utf-8")

    policy_ids = re.findall(r'@id\("([^"]+)"\)', policy)
    assert len(policy_ids) == len(set(policy_ids)) == 7
    assert 'action in ShapeP2P::Action::"LowRiskReadActions"' in policy
    assert "principal.active &&" in policy
    assert "principal.scope == resource.scope" in policy

    for action_name in CONTROLLED_WRITES:
        assert f'action == ShapeP2P::Action::"{action_name}"' in policy
        assert f'context.approval.actionName == "{action_name}"' in policy

    assert policy.count("context has approval &&") == 4
    assert policy.count("context.approval.approved &&") == 4
    assert policy.count('context.approval.approvalId != "" &&') == 4
    assert policy.count("context.approval.resource == resource") == 4
    assert 'action in ShapeP2P::Action::"BankDetailChangeActions"' in policy
    assert 'action in ShapeP2P::Action::"DeleteActions"' in policy
    assert policy.count("forbid (") == 2
    assert "unless" not in policy


def test_entity_and_request_references_are_declared() -> None:
    schema = load_json("schema.json")["ShapeP2P"]
    entities = load_json("entities.json")
    intent_cases = load_json("authorization-tests.json")["cases"]
    entity_types = {f"ShapeP2P::{entity_type}" for entity_type in schema["entityTypes"]}
    action_ids = set(schema["actions"])
    entity_ids = {entity_key(entity["uid"]) for entity in entities}

    assert len(entity_ids) == len(entities)
    assert all(entity["uid"]["type"] in entity_types for entity in entities)
    assert all(entity["parents"] == [] for entity in entities)

    for case in intent_cases:
        request = case["request"]
        assert entity_key(request["principal"]) in entity_ids
        assert entity_key(request["resource"]) in entity_ids
        assert request["action"]["type"] == "ShapeP2P::Action"
        assert request["action"]["id"] in action_ids
        for reference in nested_entity_references(request["context"]):
            assert entity_key(reference) in entity_ids


def test_authorization_table_declares_official_cedar_evaluation() -> None:
    intent = load_json("authorization-tests.json")

    assert intent["validationMode"] == "CEDAR_WASM_PARSE_VALIDATE_AUTHORIZE"
    assert intent["evaluator"] == {
        "package": "@cedar-policy/cedar-wasm",
        "version": "4.13.0",
    }
    assert (
        "official Cedar WASM parser, validator, and authorizer" in intent["limitation"]
    )
    assert "not proof" in intent["limitation"]
    assert {case["category"] for case in intent["cases"]} == set(ACTION_GROUPS)
    assert {case["expectedDecision"] for case in intent["cases"]} == {"ALLOW", "DENY"}


@pytest.mark.parametrize(
    ("case_id", "expected_decision"),
    [
        ("read-supplier-in-scope", "ALLOW"),
        ("read-invoice-cross-scope", "DENY"),
        ("read-invoice-inactive-principal", "DENY"),
        ("write-add-note-approved", "ALLOW"),
        ("write-update-exception-approved", "ALLOW"),
        ("write-submit-review-approved", "ALLOW"),
        ("write-acknowledge-variance-approved", "ALLOW"),
        ("write-missing-approval", "DENY"),
        ("write-approval-not-granted", "DENY"),
        ("write-blank-approval-id", "DENY"),
        ("write-approval-for-wrong-action", "DENY"),
        ("write-approval-for-wrong-resource", "DENY"),
        ("write-cross-scope", "DENY"),
        ("bank-change-without-approval", "DENY"),
        ("bank-change-with-apparent-approval", "DENY"),
        ("delete-invoice-without-approval", "DENY"),
        ("delete-invoice-with-apparent-approval", "DENY"),
    ],
)
def test_declared_authorization_intent(
    case_id: str,
    expected_decision: str,
) -> None:
    """Keep the reviewed table stable; TypeScript executes these cases in Cedar."""
    cases = {
        case["id"]: case for case in load_json("authorization-tests.json")["cases"]
    }

    assert cases[case_id]["expectedDecision"] == expected_decision


def test_intent_covers_approval_bypass_and_unconditional_denial_risks() -> None:
    cases = load_json("authorization-tests.json")["cases"]
    controlled_write_controls = {
        control
        for case in cases
        if case["category"] == "CONTROLLED_WRITE"
        for control in case["controls"]
    }

    assert {
        "approved",
        "missing-approval",
        "approval-false",
        "blank-approval-id",
        "wrong-action",
        "wrong-resource",
        "cross-scope",
    } <= controlled_write_controls

    for category in ("BANK_DETAIL_CHANGE", "DELETE"):
        category_cases = [case for case in cases if case["category"] == category]
        assert len(category_cases) >= 2
        assert all(case["expectedDecision"] == "DENY" for case in category_cases)
        assert all(
            "unconditional-forbid" in case["controls"] for case in category_cases
        )
        assert any("approved" in case["controls"] for case in category_cases)
