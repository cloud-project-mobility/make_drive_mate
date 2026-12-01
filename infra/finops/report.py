"""Private administrator report from exported usage, controller state and optional CE response."""

import argparse
import calendar
import json
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

from cost import BASE, ledger
from forecast import KST


def daily_coverage(periods):
    """Return the inclusive start and exclusive end of a complete run of daily buckets."""
    try:
        intervals = sorted(
            (date.fromisoformat(p["TimePeriod"]["Start"]), date.fromisoformat(p["TimePeriod"]["End"]))
            for p in periods
        )
    except (KeyError, TypeError, ValueError):
        return None
    if not intervals:
        return None
    expected = intervals[0][0]
    for start, end in intervals:
        if start != expected or (end - start).days != 1:
            return None
        expected = end
    return intervals[0][0].isoformat(), expected.isoformat()


def build(usage, state=None, billing=None):
    report = ledger(json.loads((BASE / "prices.json").read_text()), usage)
    total = Decimal(report["total"]) if report["total"] is not None else None
    units = {}
    for name, divisor, factor in [
        ("per_1000_arrivals", "valid_arrivals", 1000),
        ("per_1000_supported_prices", "supported_prices", 1000),
        ("per_completed_update", "completed_updates", 1),
        ("per_llm_explanation", "llm_explanations", 1),
        ("per_changed_chunk", "embedded_chunks", 1),
    ]:
        n = usage.get("counts", {}).get(divisor)
        units[name] = str(total * factor / n) if total is not None and n and n > 0 else None
    counts = usage.get("counts", {})
    units["valid_handled_fraction"] = (
        (counts["supported_prices"] + counts["abstained"]) / counts["valid_arrivals"]
        if counts.get("valid_arrivals")
        and counts.get("supported_prices") is not None
        and counts.get("abstained") is not None
        else None
    )
    report.update(
        unit_cost_usd=units,
        freshness=usage.get("freshness"),
        controller=None,
        estimate_at_month_end_usd=None,
        billing=None,
    )
    days = usage.get("complete_month_to_date_days")
    if total is not None and days:
        month = datetime.strptime(usage["month"], "%Y-%m")
        month_days = calendar.monthrange(month.year, month.month)[1]
        if not 1 <= days <= month_days:
            raise ValueError("invalid month-to-date denominator")
        report["estimate_at_month_end_usd"] = str(total * month_days / days)
    if state:
        data = json.loads(state["Item"]["body"]["S"])
        # Expense-only public output: exclude request arguments, ARNs and queue URLs.
        decision = data.get("decision", {})
        active = [
            r
            for r in data["tasks"].values()
            if r["status"] in ("running", "pending", "unknown", "reserved", "draining")
        ]
        rejected = sum(
            r["status"] == "rejected" or r.get("success") is False for r in data["tasks"].values()
        )
        report["controller"] = {
            "latest_decision": decision,
            "occupied_slots": len(active),
            "recent_failed_tasks": rejected,
            "spend_estimates_and_reservations_micro_usd": data["periods"],
        }
        if "observed_at" in decision:
            month_key = datetime.fromtimestamp(decision["observed_at"], KST).strftime("%Y-%m")
            used = data["periods"].get(month_key, {}).get("micros", 0)
            limit = usage.get("worker_month_budget_micro_usd")
            report["controller"]["worker_month_remaining_micro_usd"] = (
                limit - used if limit is not None else None
            )
    if billing:
        periods = billing["ResultsByTime"]
        rows = []
        for period in periods:
            for group in period["Groups"]:
                metric = group["Metrics"]["UnblendedCost"]
                rows.append(
                    {
                        "period": period.get("TimePeriod"),
                        "service": group["Keys"][0],
                        "amount": metric["Amount"],
                        "currency": metric["Unit"],
                        "estimated": period["Estimated"],
                    }
                )
        report["billing"] = {
            "metric": "UnblendedCost",
            "timezone": "UTC",
            "grouped_services": rows,
            "allocation": "only Project=DriveMate tagged charges in supplied export",
        }
        coverage = daily_coverage(periods)
        reported = None
        if coverage and not billing.get("NextPageToken") and all(r["currency"] == "USD" for r in rows):
            reported = sum((Decimal(r["amount"]) for r in rows), Decimal(0))
        report["billing"]["tagged_subtotal_usd"] = str(reported) if reported is not None else None
        comparison = usage.get("billing_comparison", {})
        matched = (
            reported is not None
            and total is not None
            and comparison.get("scope") == "Project=DriveMate"
            and comparison.get("timezone") == "UTC"
            and coverage == (comparison.get("start"), comparison.get("end"))
        )
        report["billing"]["billed_minus_ledger_usd"] = str(reported - total) if matched else None
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("usage", type=Path)
    parser.add_argument("--state", type=Path)
    parser.add_argument("--billing", type=Path)
    args = parser.parse_args()
    objects = [json.loads(p.read_text()) if p else None for p in (args.usage, args.state, args.billing)]
    print(json.dumps(build(*objects), indent=2))
