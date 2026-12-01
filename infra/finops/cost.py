"""Decimal USD ledger. Missing usage and rates remain unknown in the report."""

import csv
import json
import math
from decimal import Decimal
from pathlib import Path

BASE = Path(__file__).resolve().parent


def D(value):
    return Decimal(str(value))


def compute_cost(prices, seconds, vcpu, memory, storage=20, architecture="x86", ipv4=True):
    if not all(math.isfinite(x) and x >= 0 for x in (seconds, vcpu, memory, storage)):
        raise ValueError("invalid task usage")
    rates = prices["rates"]
    hours = D(max(60, math.ceil(seconds))) / 3600
    compute = (
        D(vcpu) * D(rates["vcpu_" + architecture]["usd"])
        + D(memory) * D(rates["gib_" + architecture]["usd"])
        + D(max(0, storage - 20)) * D(rates["extra_ephemeral_gib"]["usd"])
    )
    return hours * (compute + (D(rates["public_ipv4"]["usd"]) if ipv4 else 0))


def ledger(prices, usage):
    lines = {}
    unknown = []
    for item in usage["items"]:
        if item["quantity"] is None or item.get("rate") is None:
            unknown.append(item["category"])
            continue
        unit = prices["rates"][item["rate"]]["usd"]
        lines[item["category"]] = lines.get(item["category"], Decimal(0)) + D(unit) * D(item["quantity"])
    for task in usage["tasks"]:
        key = task["category"]
        lines[key] = lines.get(key, Decimal(0)) + compute_cost(
            prices,
            task["seconds"],
            task["vcpu"],
            task["gib"],
            task.get("storage", 20),
            task.get("arch", "x86"),
            task.get("ipv4", True),
        )
    subtotal = sum(lines.values(), Decimal(0))
    return {
        "currency": "USD",
        "source_kind": usage["source_kind"],
        "period": usage["period"],
        "known_subtotal": str(subtotal),
        "unknown_categories": unknown,
        "total": None if unknown else str(subtotal),
        "cost_by_category": {k: str(v) for k, v in lines.items()},
    }


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("usage", type=Path)
    parser.add_argument("--csv", type=Path)
    args = parser.parse_args()
    result = ledger(json.loads((BASE / "prices.json").read_text()), json.loads(args.usage.read_text()))
    if args.csv:
        with args.csv.open("w", newline="") as f:
            writer = csv.writer(f, lineterminator="\n")
            writer.writerow(["category", "estimated_usd"])
            writer.writerows(result["cost_by_category"].items())
            writer.writerows((key, "") for key in result["unknown_categories"])
    print(json.dumps(result, indent=2))
