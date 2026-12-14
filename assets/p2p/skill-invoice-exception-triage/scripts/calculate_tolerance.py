#!/usr/bin/env python3
"""Evaluate a normalized value against percentage and absolute tolerance caps."""

from __future__ import annotations

import argparse
import json
from decimal import Decimal, InvalidOperation


def decimal_argument(value: str) -> Decimal:
    try:
        parsed = Decimal(value)
    except InvalidOperation as error:
        raise argparse.ArgumentTypeError(f"invalid decimal: {value}") from error
    if not parsed.is_finite():
        raise argparse.ArgumentTypeError("value must be finite")
    return parsed


def render(value: Decimal) -> str:
    rendered = format(value, "f")
    if "." in rendered:
        rendered = rendered.rstrip("0").rstrip(".")
    return rendered or "0"


def main() -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Compare already-normalized reference and observed values. "
            "Both caps must pass."
        )
    )
    parser.add_argument("--reference", required=True, type=decimal_argument)
    parser.add_argument("--observed", required=True, type=decimal_argument)
    parser.add_argument("--percentage-cap", required=True, type=decimal_argument)
    parser.add_argument("--absolute-cap", required=True, type=decimal_argument)
    args = parser.parse_args()

    if args.percentage_cap < 0 or args.absolute_cap < 0:
        parser.error("tolerance caps must be non-negative")

    signed_variance = args.observed - args.reference
    absolute_variance = abs(signed_variance)

    result: dict[str, object] = {
        "reference": render(args.reference),
        "observed": render(args.observed),
        "signedVariance": render(signed_variance),
        "absoluteVariance": render(absolute_variance),
        "percentageCap": render(args.percentage_cap),
        "absoluteCap": render(args.absolute_cap),
    }

    if args.reference <= 0:
        result.update(
            {
                "percentageVariance": None,
                "withinPercentageCap": False,
                "withinAbsoluteCap": absolute_variance <= args.absolute_cap,
                "withinTolerance": False,
                "requiresEscalation": True,
                "decision": "ESCALATE",
                "reason": "Percentage variance requires a positive reference.",
            }
        )
    else:
        percentage_variance = absolute_variance / abs(args.reference) * Decimal(100)
        within_percentage = percentage_variance <= args.percentage_cap
        within_absolute = absolute_variance <= args.absolute_cap
        within_tolerance = within_percentage and within_absolute
        result.update(
            {
                "percentageVariance": render(percentage_variance),
                "withinPercentageCap": within_percentage,
                "withinAbsoluteCap": within_absolute,
                "withinTolerance": within_tolerance,
                "requiresEscalation": not within_tolerance,
                "decision": (
                    "WITHIN_TOLERANCE" if within_tolerance else "OUTSIDE_TOLERANCE"
                ),
            }
        )

    print(json.dumps(result, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
