"""EventBridge Lambda. Standalone public verification workers only; revision-pinned RunTask."""

import hashlib
import json
import math
import os
import time
from datetime import datetime, timezone

from cost import BASE, D, compute_cost
from forecast import Forecast, KST, observed_counts
from planner import POLICY, decide

PRICES = json.loads((BASE / "prices.json").read_text())


def load_model(path):
    if path.is_file():
        try:
            return Forecast(json.loads(path.read_text()))
        except (ValueError, TypeError, KeyError, IndexError, OverflowError):
            pass
    return None


MODEL = load_model(BASE / "forecast-model.json")
ACTIVE = {"reserved", "pending", "running", "draining", "unknown"}
MILLION = 1_000_000


def period_keys(stamp):
    t = datetime.fromtimestamp(stamp, KST)
    return [t.strftime(fmt) for fmt in ("%Y-%m-%dT%H", "%Y-%m-%d", "%Y-%m")]


def hourly_tariff():
    return compute_cost(PRICES, 3600, POLICY["worker_vcpu"], POLICY["worker_gib"], POLICY["storage_gib"])


def reservation_cost(seconds, hourly_usd=None):
    rate = hourly_tariff() if hourly_usd is None else D(hourly_usd)
    return math.ceil(D(max(60, math.ceil(seconds))) * rate * MILLION / 3600)


class State:
    def __init__(self, client, table, owner):
        self.db, self.table, self.owner = client, table, owner
        self.key = {"id": {"S": "public-aggregate-pool"}}
        self.version = 0

    def acquire(self, now):
        row = self.db.get_item(TableName=self.table, Key=self.key, ConsistentRead=True).get("Item", {})
        self.version = int(row.get("version", {"N": "0"})["N"])
        if int(row.get("until", {"N": "0"})["N"]) > now:
            return None
        data = json.loads(row.get("body", {"S": '{"tasks":{},"periods":{},"last_tick":-1}'})["S"])
        self.save(data, now, acquire=True)
        return data

    def save(self, data, now, acquire=False, release=False):
        expected = (
            {"ConditionExpression": "attribute_not_exists(id)"}
            if not self.version
            else {
                "ConditionExpression": "#v = :v",
                "ExpressionAttributeNames": {"#v": "version"},
                "ExpressionAttributeValues": {":v": {"N": str(self.version)}},
            }
        )
        if not acquire:
            expected["ConditionExpression"] += " AND #o = :o AND #u > :n"
            expected["ExpressionAttributeNames"].update({"#o": "owner", "#u": "until"})
            expected["ExpressionAttributeValues"].update({":o": {"S": self.owner}, ":n": {"N": str(now)}})
        self.db.put_item(
            TableName=self.table,
            Item={
                **self.key,
                "version": {"N": str(self.version + 1)},
                "owner": {"S": self.owner},
                "until": {"N": str(0 if release else now + 55)},
                "body": {"S": json.dumps(data, separators=(",", ":"), allow_nan=False)},
            },
            **expected,
        )
        self.version += 1


def charge(data, keys, count=0, micros=0):
    for key in keys:
        period = data["periods"].setdefault(key, {"starts": 0, "micros": 0})
        period["starts"] += count
        period["micros"] += micros


def allowance(data, keys, unit, limits):
    left = POLICY["max_workers"]
    for key, count_cap, money_cap in zip(
        keys,
        (POLICY["hourly_starts"], POLICY["daily_starts"], POLICY["monthly_starts"]),
        limits,
        strict=True,
    ):
        used = data["periods"].get(key, {"starts": 0, "micros": 0})
        left = min(left, count_cap - used["starts"], (money_cap - used["micros"]) // unit)
    return max(0, left)


def reconcile(ecs, record, data):
    # Ambiguous reservations always occupy a slot, including during ECS eventual consistency.
    if not record.get("arn"):
        return
    response = ecs.describe_tasks(cluster=record["args"]["cluster"], tasks=[record["arn"]])
    tasks = response.get("tasks", [])
    if response.get("failures") or len(tasks) != 1 or tasks[0]["taskArn"] != record["arn"]:
        record["status"] = "unknown"
        return
    task = tasks[0]
    status = task["lastStatus"]
    if status == "STOPPED":
        start, stop = task.get("pullStartedAt"), task.get("stoppedAt")
        if start and stop and stop >= start:
            actual = reservation_cost((stop - start).total_seconds(), record.get("hourly_usd"))
            charge(data, record["periods"], micros=actual - record["reserved_micros"])
            record["estimated_micros"] = actual
        if task.get("stopCode") == "SpotInterruption":
            data["spot_failed"] = True
        record["status"] = "stopped"
        record["success"] = bool(task.get("containers")) and all(
            c.get("exitCode") == 0 for c in task["containers"]
        )
    elif status == "RUNNING" and task.get("desiredStatus") != "STOPPED":
        record["status"] = "running"
    else:
        record["status"] = "draining" if task.get("desiredStatus") == "STOPPED" else "pending"


def dispatch(ecs, record):
    response = ecs.run_task(**record["args"])
    tasks = response.get("tasks", [])
    if len(tasks) == 1 and tasks[0].get("taskArn"):
        record["arn"] = tasks[0]["taskArn"]
        record["status"] = "pending"
    elif response.get("failures") and not tasks:
        record["status"] = "rejected"
    else:
        record["status"] = "unknown"
    record["placement_failures"] = len(response.get("failures", []))


def run_tick(store, ecs, data, obs, request, limits, enabled, prediction=None, clock=time.time):
    now = obs["now"]
    keys = period_keys(now)
    tick = now // POLICY["tick_seconds"]
    # Startup allowance includes image pull and shutdown headroom; this is a spending estimate.
    unit = reservation_cost(POLICY["worker_lifetime_seconds"] + POLICY["startup_p95_seconds"] + 30)
    for token, record in list(data["tasks"].items()):
        if record["status"] in ACTIVE:
            reconcile(ecs, record, data)
        if record["status"] not in ACTIVE and now - record["created"] > 86400:
            del data["tasks"][token]
    active_periods = {k for r in data["tasks"].values() if r["status"] in ACTIVE for k in r["periods"]}
    data["periods"] = {k: v for k, v in data["periods"].items() if k in active_periods or k in keys}
    active = [r for r in data["tasks"].values() if r["status"] in ACTIVE]
    running = sum(r["status"] == "running" for r in active)
    draining = sum(r["status"] == "draining" for r in active)
    obs.update(
        running=running,
        draining=draining,
        pending=len(active) - running - draining,
        start_allowance=allowance(data, keys, unit, limits),
    )
    obs["prewarm_left"] = max(
        0, POLICY["max_prewarm_per_day"] - data["periods"].get(keys[1], {}).get("prewarm", 0)
    )
    if obs.get("backlog") == 0 and obs.get("inflight") == 0 and not active:
        data.pop("spot_failed", None)
        data.pop("fallback_used", None)
    decision = decide(obs, prediction=prediction, enable_forecast=POLICY["apply_forecast"])
    decision.update(
        metric_errors=obs.get("metric_errors", []),
        arrivals_per_second=obs.get("arrivals_per_second"),
        oldest_seconds=obs.get("oldest_seconds"),
        mode="canary" if enabled else "shadow",
        reserve_per_start_usd=unit / MILLION,
        model_sha256=MODEL.model["sha256"] if MODEL else None,
        shadow_forecast_jobs_s=prediction,
    )
    if enabled and not obs.get("maintenance") and obs.get("demo_until", 0) <= now:
        if tick > data["last_tick"]:
            spot = (
                request.get("capacityProviderStrategy", [{}])[0].get("capacityProvider") == "FARGATE_SPOT"
            )
            fallback = (
                spot
                and data.get("spot_failed")
                and not data.get("fallback_used")
                and (obs.get("oldest_seconds") or 0)
                >= POLICY["clear_queue_seconds"] - POLICY["startup_p95_seconds"]
                and decision["starts"] > 0
            )
            if fallback:
                # One checkpoint-safe on-demand attempt per continuously busy queue episode.
                data["fallback_used"] = True
                request = {k: v for k, v in request.items() if k != "capacityProviderStrategy"}
                request["launchType"] = "FARGATE"
                decision["starts"] = 1
                decision["target"] = len(active) + 1
                decision["reasons"].append("spot_deadline_fallback")
            for number in range(decision["starts"]):
                token = hashlib.sha256(
                    f"{request['cluster']}/public-aggregate/{tick}/{number}".encode()
                ).hexdigest()
                data["tasks"][token] = {
                    "created": now,
                    "status": "reserved",
                    "periods": keys,
                    "prewarm": "forecast_prewarm" in decision["reasons"],
                    "reserved_micros": unit,
                    "hourly_usd": str(hourly_tariff()),
                    "args": {**request, "clientToken": token},
                }
                charge(data, keys, count=1, micros=unit)
                if "forecast_prewarm" in decision["reasons"]:
                    daily = data["periods"][keys[1]]
                    daily["prewarm"] = daily.get("prewarm", 0) + 1
            data["last_tick"] = tick
        for record in data["tasks"].values():
            if record["status"] not in {"reserved", "unknown"} or record.get("arn"):
                continue
            # Keep the reservation indefinitely on prolonged ambiguity. Reconcile manually.
            if now - record["created"] > 900:
                record["status"] = "unknown"
                continue
            if (
                (obs.get("backlog") == 0 and not record.get("prewarm"))
                or "metrics_missing_or_stale" in decision["reasons"]
                or "downstream_limited" in decision["reasons"]
            ):
                continue
            store.save(data, int(clock()))  # persist full original args and recheck fenced ownership
            dispatch(ecs, record)
            if record["status"] == "rejected":
                # A definite rejection with zero tasks incurs no Fargate runtime.
                charge(data, record["periods"], micros=-record["reserved_micros"])
                record["estimated_micros"] = 0
                if (
                    record["args"].get("capacityProviderStrategy", [{}])[0].get("capacityProvider")
                    == "FARGATE_SPOT"
                ):
                    data["spot_failed"] = True
    data["decision"] = decision
    store.save(data, int(clock()), release=True)
    return decision


def sample(sqs, cw, queue, now):
    attrs = sqs.get_queue_attributes(
        QueueUrl=queue,
        AttributeNames=["ApproximateNumberOfMessages", "ApproximateNumberOfMessagesNotVisible"],
    )["Attributes"]
    end = now // 300 * 300
    warnings = []
    try:
        buckets = dict(observed_counts(cw, queue, end - 3600, end))
    except Exception as error:
        buckets = {}
        warnings.append("arrivals_" + type(error).__name__)
    recent = [buckets.get(t) for t in range(end - 3300, end + 1, 300)]
    prediction = None
    if MODEL and MODEL.ready_for_queue(
        queue, end, POLICY["min_training_days"], POLICY["max_model_age_days"]
    ):
        prediction = MODEL.estimate(end, recent)
    try:
        age_response = cw.get_metric_statistics(
            Namespace="AWS/SQS",
            MetricName="ApproximateAgeOfOldestMessage",
            Dimensions=[{"Name": "QueueName", "Value": queue.rsplit("/", 1)[-1]}],
            StartTime=datetime.fromtimestamp(end - 300, timezone.utc),
            EndTime=datetime.fromtimestamp(end, timezone.utc),
            Period=300,
            Statistics=["Maximum"],
        )
        ages = age_response["Datapoints"]
    except Exception as error:
        ages = []
        warnings.append("oldest_age_" + type(error).__name__)
    return {
        "now": now,
        "sample_end": now,
        "metric_errors": warnings,
        "oldest_seconds": ages[0]["Maximum"] if ages else None,
        "backlog": int(attrs["ApproximateNumberOfMessages"]),
        "inflight": int(attrs["ApproximateNumberOfMessagesNotVisible"]),
        "arrivals_per_second": recent[-1] / 300 if recent[-1] is not None else None,
    }, prediction


def handler(event, context):
    import boto3
    from botocore.config import Config

    now = int(time.time())
    # A replayed old schedule may inspect state but must not make a fresh decision.
    when = int(datetime.fromisoformat(event["time"].replace("Z", "+00:00")).timestamp())
    if not 0 <= now - when <= POLICY["metric_ttl_seconds"]:
        return {"mode": "ignored", "reason": "stale_trigger"}
    region = os.environ["AWS_REGION"]
    if region != PRICES["region"]:
        raise ValueError("install a reviewed price catalog for this region")
    cfg = Config(connect_timeout=2, read_timeout=4, retries={"total_max_attempts": 1})
    clients = {s: boto3.client(s, config=cfg) for s in ("ecs", "dynamodb", "sqs", "cloudwatch")}
    obs, prediction = sample(clients["sqs"], clients["cloudwatch"], os.environ["QUEUE"], now)
    obs["demo_until"] = int(os.environ.get("DEMO_UNTIL", "0"))
    store = State(clients["dynamodb"], os.environ["STATE_TABLE"], context.aws_request_id)
    data = store.acquire(now)
    if data is None:
        return {"mode": "ignored", "reason": "active_lease"}
    args = {
        "cluster": os.environ["CLUSTER"],
        "taskDefinition": os.environ["TASK_DEF"],
        "launchType": "FARGATE",
        "count": 1,
        "startedBy": "drivemate-aggregate-controller",
        "propagateTags": "TASK_DEFINITION",
        "networkConfiguration": {
            "awsvpcConfiguration": {
                "subnets": os.environ["SUBNETS"].split(","),
                "securityGroups": [os.environ["SECURITY_GROUP"]],
                "assignPublicIp": "ENABLED",
            }
        },
    }
    if os.environ.get("CAPACITY") == "FARGATE_SPOT":
        del args["launchType"]
        args["capacityProviderStrategy"] = [{"capacityProvider": "FARGATE_SPOT", "weight": 1}]
    limits = [int(os.environ[f"{period}_BUDGET_MICRO_USD"]) for period in ("HOUR", "DAY", "MONTH")]
    return run_tick(
        store, clients["ecs"], data, obs, args, limits, os.environ["MODE"] == "canary", prediction
    )
