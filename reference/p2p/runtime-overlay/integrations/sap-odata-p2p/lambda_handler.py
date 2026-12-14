"""AgentCore Gateway Lambda adapter for the selected SAP-shaped MCP contract."""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path
from typing import Any

FIXTURE_PATH = Path(__file__).parent / "fixtures" / "synthetic-sap-p2p.json"

with FIXTURE_PATH.open(encoding="utf-8") as fixture_file:
    FIXTURE: dict[str, Any] = json.load(fixture_file)


def _tool_name(context: Any) -> str:
    client_context = getattr(context, "client_context", None)
    custom = getattr(client_context, "custom", None) or {}
    visible = custom.get("bedrockAgentCoreToolName", "")
    delimiter = "___"
    if delimiter not in visible:
        raise ValueError("AgentCore Gateway did not supply a tool name.")
    return visible.split(delimiter, maxsplit=1)[1]


def _service(service_id: str) -> dict[str, Any]:
    for service in FIXTURE["services"]:
        if service["id"] == service_id:
            return service
    raise ValueError(f"Unknown serviceId: {service_id}")


def _entity(service_id: str, entity_set: str) -> dict[str, Any]:
    for entity in _service(service_id)["entitySets"]:
        if entity["name"] == entity_set:
            return entity
    raise ValueError(f"Unknown entitySet: {entity_set}")


def _records(service_id: str, entity_set: str) -> list[dict[str, Any]]:
    _entity(service_id, entity_set)
    return FIXTURE["data"][service_id][entity_set]


def _matches(record: dict[str, Any], condition: dict[str, Any]) -> bool:
    left = record.get(condition["field"])
    right = condition.get("value")
    operator = condition["operator"]
    if operator == "eq":
        return left == right
    if operator == "ne":
        return left != right
    if operator == "gt":
        return left > right
    if operator == "ge":
        return left >= right
    if operator == "lt":
        return left < right
    if operator == "le":
        return left <= right
    raise ValueError(f"Unsupported filter operator: {operator}")


def _filtered(event: dict[str, Any]) -> list[dict[str, Any]]:
    records = _records(event["serviceId"], event["entitySet"])
    filters = event.get("filters", [])
    return [
        record
        for record in records
        if all(_matches(record, condition) for condition in filters)
    ]


def _find_services(event: dict[str, Any]) -> dict[str, Any]:
    query = str(event.get("query", "")).lower()
    services = [
        {
            "id": service["id"],
            "title": service["title"],
            "version": service["version"],
            "description": service["description"],
        }
        for service in FIXTURE["services"]
        if not query
        or query
        in " ".join(
            (
                service["id"],
                service["title"],
                service["description"],
            )
        ).lower()
    ]
    return {"profile": FIXTURE["profile"], "services": services}


def _metadata(event: dict[str, Any]) -> dict[str, Any]:
    service = _service(event["serviceId"])
    entity_name = event.get("entitySet")
    entities = service["entitySets"]
    if entity_name:
        entities = [_entity(event["serviceId"], entity_name)]
    return {
        "profile": FIXTURE["profile"],
        "serviceId": event["serviceId"],
        "entitySets": deepcopy(entities),
    }


def _hints(event: dict[str, Any]) -> dict[str, Any]:
    service = _service(event["serviceId"])
    return {
        "profile": FIXTURE["profile"],
        "serviceId": event["serviceId"],
        "hints": list(service["hints"]),
    }


def _read(event: dict[str, Any]) -> dict[str, Any]:
    records = _filtered(event)
    skip = int(event.get("skip", 0))
    top = int(event.get("top", 25))
    page = records[skip : skip + top]
    selected = event.get("select")
    if selected:
        page = [{field: record.get(field) for field in selected} for record in page]
    next_skip = skip + top if skip + top < len(records) else None
    return {
        "@odata.context": (
            "https://synthetic.invalid/sap/opu/odata/sap/"
            f"{event['serviceId']}/$metadata#{event['entitySet']}"
        ),
        "@odata.count": len(records),
        "value": deepcopy(page),
        "nextSkip": next_skip,
    }


def _count(event: dict[str, Any]) -> dict[str, Any]:
    return {
        "@odata.context": (
            "https://synthetic.invalid/sap/opu/odata/sap/"
            f"{event['serviceId']}/$metadata#{event['entitySet']}/$count"
        ),
        "count": len(_filtered(event)),
    }


def handler(
    event: dict[str, Any],
    context: Any,
) -> dict[str, Any]:
    """Read-only Gateway transport. This Lambda has no mutation implementation.

    Native Harness writes are handed to a separate trusted customer-side MCP
    client, whose server requires fresh human form elicitation.
    """
    functions = {
        "find_sap_services": _find_services,
        "get_metadata": _metadata,
        "get_service_hints": _hints,
        "odata_read": _read,
        "odata_count": _count,
    }
    tool = _tool_name(context)
    if tool == "odata_execute_approved_action":
        raise PermissionError(
            "Gateway writes are denied; use the human-approved inline handoff."
        )
    if tool not in functions:
        raise ValueError("The requested Gateway tool is not implemented.")
    return functions[tool](event)
