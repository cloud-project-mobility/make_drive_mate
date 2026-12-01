"""Pure capacity decision for independent, short-lived public aggregate workers."""

import json
import math
from pathlib import Path

BASE = Path(__file__).resolve().parent
POLICY = json.loads((BASE / "policy.json").read_text())


def decide(obs, policy=POLICY, prediction=None, enable_forecast=False):
    current = obs["running"] + obs["pending"] + obs.get("draining", 0)
    reasons = []
    target = current
    age = obs["now"] - obs["sample_end"]
    fresh = 0 <= age <= policy["metric_ttl_seconds"]
    forecast_ok = (
        isinstance(prediction, (int, float))
        and math.isfinite(prediction)
        and prediction >= 0
        and enable_forecast
    )
    if obs.get("maintenance") or obs.get("demo_until", 0) > obs["now"]:
        reasons.append("changes_paused")
    elif not fresh or obs.get("backlog") is None:
        reasons.append("metrics_missing_or_stale")
    elif obs.get("db_limited") or obs.get("provider_limited"):
        reasons.append("downstream_limited")
    else:
        backlog = obs["backlog"]
        arrival = obs.get("arrivals_per_second")
        if arrival is None:
            reasons.append("arrival_metric_missing")
        rate = max(arrival or 0, prediction if forecast_ok else 0)
        needed = math.ceil(
            (rate + backlog / policy["clear_queue_seconds"]) / policy["jobs_per_second_per_worker"]
        )
        if backlog and (obs.get("oldest_seconds") or 0) >= policy["clear_queue_seconds"]:
            needed = policy["max_workers"]
            reasons.append("queue_deadline")
        if backlog:
            # Standalone tasks must have useful work. One logical job never fans out.
            target = min(max(needed, 1), backlog, policy["max_workers"])
            reasons.append("observed_work")
        elif forecast_ok and obs.get("prewarm_left", 0) > 0 and needed:
            target = min(needed, 1)
            reasons.append("forecast_prewarm")
        elif arrival is None or obs.get("inflight", 0):
            reasons.append("hold_inflight_or_unknown")
        else:
            target = 0
            reasons.append("finish_and_exit")
        if arrival is None:
            target = max(current, target)
        if target > current:
            target = max(current, min(target, current + max(0, obs["start_allowance"])))
            if obs["start_allowance"] < 1:
                reasons.append("start_budget_exhausted")
    return {
        "policy": policy["version"],
        "observed_at": obs["now"],
        "sample_age_seconds": age,
        "running": obs["running"],
        "pending": obs["pending"],
        "draining": obs.get("draining", 0),
        "backlog": obs.get("backlog"),
        "forecast_jobs_s": prediction if forecast_ok else None,
        "target": target,
        "starts": max(0, target - current),
        "reasons": reasons,
        "api_replicas": policy["api_replicas"],
    }
