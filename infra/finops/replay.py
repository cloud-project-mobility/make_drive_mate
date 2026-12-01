"""Reproduce a chronological synthetic public-aggregate workload. No AWS credentials."""

import argparse
import csv
import json
import random
from collections import deque
from datetime import datetime
from pathlib import Path

from cost import BASE, compute_cost
from forecast import Forecast, KST, TICK, fit, quantile
from planner import POLICY, decide

START = int(datetime(2026, 11, 1, tzinfo=KST).timestamp())
TRAIN_DAYS = 14
EVAL_DAYS = 3
DAY = 86400
PRICES = json.loads((BASE / "prices.json").read_text())


def fixture():
    rng = random.Random(20261129)
    events = []
    for day in range(TRAIN_DAYS + EVAL_DAYS):
        # Quiet overnight, a repeatable two-stage rise and a short afternoon burst.
        for minute, count in [(9 * 60, 3), (9 * 60 + 5, 22), (9 * 60 + 10, 30), (15 * 60, 25)]:
            for _ in range(count + rng.randrange(4)):
                events.append(START + day * DAY + 60 * minute + rng.randrange(0, 240, 10))
        if day == TRAIN_DAYS + 1:
            events += [START + day * DAY + 22 * 3600 + s for s in range(0, 180, 10)]
    return sorted(events)


def aggregate(events):
    rows = []
    arrivals = deque(events)
    for end in range(START + TICK, START + (TRAIN_DAYS + EVAL_DAYS) * DAY + 1, TICK):
        count = 0
        while arrivals and arrivals[0] < end:
            arrivals.popleft()
            count += 1
        rows.append((end, count))
    return rows


def forecasts(rows):
    train = TRAIN_DAYS * DAY // TICK
    values = {}
    metrics = {}
    models = {}
    for horizon in (1, 6):
        model = Forecast(fit(rows[:train], horizon))
        models[f"{horizon * 5}min"] = {
            k: model.model[k]
            for k in ("version", "sha256", "start", "end", "buckets", "horizon_ticks", "source")
        }
        histories = {name: [] for name in ("knn_q90", "ewma", "prior_hour_q90")}
        for i in range(train, len(rows) - horizon + 1):
            recent = [n for _, n in rows[i - 12 : i]]
            now = rows[i - 1][0]
            # Fit coefficients on older observations; the first prediction is for the bucket
            # after training ends. The step at the training boundary uses the rule fallback.
            estimate = model.estimate(now, recent)
            if estimate is None:
                continue
            actual = sum(n for _, n in rows[i : i + horizon]) / horizon
            ewma = recent[0]
            for n in recent[1:]:
                ewma = 0.3 * n + 0.7 * ewma
            peers = [rows[j][1] for j in range(0, train) if (j % 288) // 12 == (i % 288) // 12]
            choices = (estimate * TICK, ewma, quantile(peers, 0.9))
            for (name, records), guess in zip(histories.items(), choices):
                records.append((actual, guess))
            if horizon == 1:
                values[now] = estimate
        for name, records in histories.items():
            losses = [max(0.9 * (a - p), -0.1 * (a - p)) for a, p in records]
            metrics[f"{name}_{horizon * 5}min"] = {
                "windows": len(records),
                "pinball_loss_q90": round(sum(losses) / len(losses), 4),
                "above_prediction_fraction": round(sum(a > p for a, p in records) / len(records), 4),
                "missed_bursts_actual_ge_12": sum(a >= 12 and p < 12 for a, p in records),
                "false_positive_nonzero": sum(a == 0 and p > 0 for a, p in records),
            }
    return values, metrics, models


def simulate(events, predictions, ai):
    # 10-second time steps; jobs take 20s and each worker serves one job at a time.
    start, end = START + TRAIN_DAYS * DAY, START + (TRAIN_DAYS + EVAL_DAYS) * DAY
    arrivals = deque(t for t in events if t >= start)
    recent, queue = deque(), deque()
    workers, lifetimes, waits, responses = [], [], [], []
    decisions, starts = [], []
    idle_seconds = 0
    prewarm = {}
    for now in range(start, end, 10):
        # Closed bucket ends at now; arrivals exactly at now are counted in the next bucket.
        while arrivals and arrivals[0] < now:
            when = arrivals.popleft()
            recent.append(when)
            queue.append(when)
        while recent and recent[0] < now - TICK:
            recent.popleft()
        for w in workers.copy():
            if w["job"] is not None and w["free"] <= now:
                responses.append(now - w["job"])
                w["job"] = None
            if now < w["ready"] or w["job"] is not None:
                continue
            if now - w["ready"] + 55 >= POLICY["worker_lifetime_seconds"]:
                workers.remove(w)
                lifetimes.append(now - w["start"])
            elif queue:
                job = queue.popleft()
                waits.append(now - job)
                w.update(job=job, free=now + 20)
            elif now - w["free"] >= POLICY["idle_poll_seconds"]:
                workers.remove(w)
                lifetimes.append(now - w["start"])
            else:
                idle_seconds += 10
        if now % TICK == 0:
            hour = sum(t // 3600 == now // 3600 for t in starts)
            local_day = (now - START) // DAY
            day = sum((t - START) // DAY == local_day for t in starts)
            allowance = min(
                POLICY["hourly_starts"] - hour,
                POLICY["daily_starts"] - day,
                POLICY["monthly_starts"] - len(starts),
            )
            pending = sum(w["ready"] > now for w in workers)
            obs = {
                "now": now,
                "sample_end": now,
                "oldest_seconds": now - queue[0] if queue else 0,
                "backlog": len(queue),
                "inflight": sum(w["job"] is not None for w in workers),
                "running": len(workers) - pending,
                "pending": pending,
                "start_allowance": allowance,
                "arrivals_per_second": len(recent) / TICK,
                "prewarm_left": 1 - prewarm.get(local_day, 0),
            }
            dec = decide(obs, prediction=predictions.get(now), enable_forecast=ai)
            if dec["starts"]:
                decisions.append(
                    {
                        "kst": datetime.fromtimestamp(now, KST).isoformat(),
                        "starts": dec["starts"],
                        "backlog": len(queue),
                        "reason": dec["reasons"],
                    }
                )
            if "forecast_prewarm" in dec["reasons"] and dec["starts"]:
                prewarm[local_day] = 1
            for _ in range(dec["starts"]):
                ready = now + POLICY["startup_p95_seconds"]
                workers.append({"start": now, "ready": ready, "free": ready, "job": None})
                starts.append(now)
    if workers:
        lifetimes.extend(end - w["start"] for w in workers)
    worker_usd = sum(
        float(compute_cost(PRICES, s, POLICY["worker_vcpu"], POLICY["worker_gib"])) for s in lifetimes
    )
    rates = PRICES["rates"]

    def cost(name, quantity):
        return quantity * float(rates[name]["usd"])

    ticks = EVAL_DAYS * DAY // TICK
    # Scenario assumptions, not production metering: common DDB records at 2KB/write,
    # 1 RRU/tick; SQS depth checks + per-worker receive/delete and final idle receive.
    k = 2 if ai else 1
    overhead = (
        cost("lambda_request", ticks)
        + cost("lambda_gb_second", ticks * 0.125 * 0.1 * k)
        + cost("dynamo_read_unit", ticks)
        + cost("dynamo_write_unit", 4 * ticks + 2 * len(starts))
        + cost("sqs_request", ticks + 3 * len(responses) + len(starts))
        + cost("cw_metric_request", 2 * ticks)
        + cost("s3_get", len(responses))
        + cost("s3_put", len(responses))
    )
    return {
        "arrivals": sum(t >= start for t in events),
        "succeeded": len(responses),
        "pending_at_end": len(queue) + sum(w["job"] is not None for w in workers),
        "starts": len(starts),
        "forecast_only_starts": len(prewarm),
        "task_seconds": sum(lifetimes),
        "ready_idle_seconds": idle_seconds,
        "cold_start_seconds_assumed": POLICY["startup_p95_seconds"],
        "wait_seconds": {f"p{int(q * 100)}": quantile(waits, q) for q in (0.50, 0.95, 0.99)},
        "response_seconds": {f"p{int(q * 100)}": quantile(responses, q) for q in (0.50, 0.95, 0.99)},
        "wait_over_queue_target": sum(w > POLICY["clear_queue_seconds"] for w in waits),
        "worker_usd": round(worker_usd, 8),
        "controller_queue_observation_storage_requests_usd": round(overhead, 8),
        "estimated_known_subtotal_usd": round(overhead + worker_usd, 8),
        "decisions": decisions,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--report", type=Path)
    parser.add_argument("--trace-csv", type=Path)
    args = parser.parse_args()
    events = fixture()
    rows = aggregate(events)
    if args.trace_csv:
        with args.trace_csv.open("w", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["bucket_end_epoch", "synthetic_valid_arrivals"])
            writer.writerows(rows)
    values, metrics, models = forecasts(rows)
    rule, ai = [simulate(events, values, enabled) for enabled in (False, True)]
    extra = (
        ai["controller_queue_observation_storage_requests_usd"]
        - rule["controller_queue_observation_storage_requests_usd"]
    )
    saved = rule["worker_usd"] - ai["worker_usd"]
    report = {
        "source_kind": "synthetic replay",
        "scope": "separate public aggregate jobs",
        "training_kst": "2026-11-01 to 2026-11-15 00:00 (exclusive interval end)",
        "evaluation_kst": "2026-11-15 00:00 to 2026-11-18 00:00",
        "forecast_metrics": metrics,
        "forecast_models": models,
        "rules": rule,
        "ai_shadow_candidate": ai,
        "worker_cost_avoided_usd": round(saved, 8),
        "incremental_control_usd": round(extra, 8),
        "modeled_net_benefit_usd": round(saved - extra, 8),
        "actual_billed_cost_usd": None,
    }
    rendered = json.dumps(report, indent=2) + "\n"
    if args.report:
        args.report.write_text(rendered)
    else:
        print(rendered, end="")


if __name__ == "__main__":
    main()
