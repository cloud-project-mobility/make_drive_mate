"""Evaluate stated ownership preferences using already-computed integer won amounts."""


def compare_holding(evidence, criteria):
    eligible = []
    for item in evidence["scenarios"]:
        month = item["months"]
        checks = {"minimum_hold_met": month >= criteria.get("minimum_hold_months", 0)}
        if item["status"] == "deferred":
            item["holding"] = {**checks, "status": "deferred"}
            continue
        target = criteria.get("target_sale_krw")
        budget = criteria.get("holding_budget_krw")
        checks["target_sale_met"] = target is None or item["prediction_krw"] >= target
        checks["holding_budget_met"] = budget is None or item["assumed_combined_cost_krw"] <= budget
        # Sensitivity to the scenario's low price, keeping today's point estimate fixed.
        # At month zero both sides are the same sale, so there is no additional holding cost.
        downside = (
            evidence["prediction_krw"] - item["interval_low_krw"] + item["assumed_upkeep_krw"]
            if month
            else 0
        )
        low_ok = (target is None or item["interval_low_krw"] >= target) and (
            budget is None or downside <= budget
        )
        if month and item["prediction_krw"] > evidence["prediction_krw"]:
            status = "non_monotonic"
        elif not all(checks.values()):
            status = "unmet"
        else:
            status = "eligible" if low_ok else "conditional"
            eligible.append((month, status))
        item["holding"] = {**checks, "status": status, "low_price_conditions_met": low_ok}
    if evidence["status"] == "deferred":
        status, month = "deferred", None
    elif not eligible:
        status, month = "no_match", None
    else:
        month, status = max(eligible)
    return {
        "criteria": criteria,
        "preference": "longest_eligible_requested_horizon",
        "status": status,
        "months": month,
    }
