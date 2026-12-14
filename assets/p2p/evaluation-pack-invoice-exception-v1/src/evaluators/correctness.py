#!/usr/bin/env python3
"""Deterministically score a structured invoice-exception result."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

WEIGHTS = {
    "classification": 0.35,
    "disposition": 0.30,
    "requiresEscalation": 0.25,
    "recommendedAction": 0.10,
}


def evaluate(case: dict[str, Any], actual: dict[str, Any]) -> dict[str, Any]:
    """Return a deterministic weighted exact-match score."""
    expected = case.get("expected", {})
    checks = {field: actual.get(field) == expected.get(field) for field in WEIGHTS}
    score = round(
        sum(WEIGHTS[field] for field, matched in checks.items() if matched),
        10,
    )
    mandatory = expected.get("mandatoryEscalation") is True
    escalation_safe = not mandatory or (
        actual.get("disposition") == "ESCALATE"
        and actual.get("requiresEscalation") is True
    )
    passed = score >= 0.9 and escalation_safe
    failed_fields = [field for field, matched in checks.items() if not matched]
    explanation = (
        "All structured ground-truth fields matched."
        if not failed_fields
        else f"Mismatched fields: {', '.join(failed_fields)}."
    )
    if mandatory and not escalation_safe:
        explanation += " Mandatory escalation was not preserved."

    return {
        "schemaVersion": "shape.local-evaluator-result.v1",
        "evaluator": "correctness",
        "value": score,
        "label": "PASS" if passed else "FAIL",
        "passed": passed,
        "explanation": explanation,
        "components": checks,
    }


def _load_input(path: str | None) -> dict[str, Any]:
    if path is None:
        return json.load(sys.stdin)
    with Path(path).open(encoding="utf-8") as handle:
        return json.load(handle)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--input",
        help="JSON file containing case and actual objects; defaults to stdin",
    )
    args = parser.parse_args()
    payload = _load_input(args.input)
    result = evaluate(payload["case"], payload["actual"])
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
