import copy
import hashlib
import io
import json
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from aws_snapshot import billing_snapshot
from report import build
from controller import PRICES, State, load_model, sample, period_keys, run_tick
from cost import D, compute_cost, ledger
from forecast import Forecast, fit, observed_counts, dataset_id
from planner import decide
from template import definition

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend/scripts"))
from public_report_worker import verify


class Store:
    def __init__(self):
        self.data = {"tasks": {}, "periods": {}, "last_tick": -1}

    def save(self, data, now, release=False):
        self.data = copy.deepcopy(data)


class ECS:
    def __init__(self):
        self.calls = []
        self.response = {"tasks": [{"taskArn": "own-task"}]}
        self.describe = {"tasks": [{"taskArn": "own-task", "lastStatus": "PENDING"}]}

    def run_task(self, **args):
        self.calls.append(copy.deepcopy(args))
        if isinstance(self.response, Exception):
            raise self.response
        return self.response

    def describe_tasks(self, **args):
        return self.describe


class PolicyTest(unittest.TestCase):
    def setUp(self):
        self.obs = {
            "now": 3000000,
            "sample_end": 3000000,
            "running": 0,
            "pending": 0,
            "start_allowance": 2,
            "backlog": 1,
            "arrivals_per_second": 1,
        }
        self.store, self.ecs = Store(), ECS()

    def tick(self, **values):
        obs = {**self.obs, **values}
        return run_tick(
            self.store,
            self.ecs,
            copy.deepcopy(self.store.data),
            obs,
            {"cluster": "approved", "taskDefinition": "verify:5", "count": 1},
            [1000000] * 3,
            values.get("enabled", True),
            clock=lambda: obs["now"],
        )

    def test_idle_burst_and_deadline(self):
        self.assertEqual(decide({**self.obs, "backlog": 0})["target"], 0)
        self.assertEqual(decide(self.obs)["starts"], 1)
        self.assertEqual(decide({**self.obs, "backlog": 100, "pending": 1})["starts"], 1)
        self.assertEqual(
            decide({**self.obs, "arrivals_per_second": 0, "oldest_seconds": 601, "backlog": 3})["starts"], 2
        )

    def test_missing_busy_deployment_demo_and_forecast_failure(self):
        for changes in (
            {"sample_end": 0},
            {"sample_end": self.obs["now"] + 1},
            {"maintenance": True},
            {"db_limited": True},
            {"provider_limited": True},
            {"demo_until": self.obs["now"] + 2},
            {"backlog": 0, "inflight": 1},
            {"backlog": 0, "arrivals_per_second": None},
        ):
            with self.subTest(changes=changes):
                self.assertEqual(decide({**self.obs, "running": 1, **changes})["target"], 1)
        for invalid in (float("nan"), -1, float("inf"), None):
            self.assertEqual(decide(self.obs, prediction=invalid, enable_forecast=True)["starts"], 1)
        empty = {**self.obs, "backlog": 0, "prewarm_left": 1}
        self.assertEqual(decide(empty, prediction=0.1, enable_forecast=True)["starts"], 1)

    def test_shadow_then_canary_duplicate_and_pending(self):
        self.tick(enabled=False)
        self.assertEqual(self.ecs.calls, [])
        self.tick()
        self.tick()
        result = self.tick(now=self.obs["now"] + 300)
        self.assertEqual(len(self.ecs.calls), 1)
        self.assertEqual(result["pending"], 1)

    def test_unknown_launch_reuses_original_request_after_timeout(self):
        self.ecs.response = TimeoutError()
        with self.assertRaises(TimeoutError):
            self.tick()
        self.ecs.response = {"tasks": [{"taskArn": "own-task"}]}
        self.tick(now=self.obs["now"] + 300)
        self.assertEqual(self.ecs.calls[0], self.ecs.calls[1])
        self.assertEqual(len(self.store.data["tasks"]), 1)

    def test_old_unknown_and_missing_describe_never_freed(self):
        self.ecs.response = {"tasks": [], "failures": []}
        self.tick()
        self.tick(now=self.obs["now"] + 1200, sample_end=self.obs["now"] + 1200)
        self.assertEqual(len(self.ecs.calls), 1)
        self.assertEqual(next(iter(self.store.data["tasks"].values()))["status"], "unknown")
        self.store, self.ecs = Store(), ECS()
        self.tick()
        self.ecs.describe = {"tasks": [], "failures": [{"reason": "MISSING"}]}
        self.tick(now=self.obs["now"] + 300)
        self.assertEqual(len(self.ecs.calls), 1)

    def test_placement_failure_counts_against_start_limit(self):
        self.ecs.response = {"tasks": [], "failures": [{"reason": "capacity"}]}
        for t in (0, 300, 600):
            self.tick(now=self.obs["now"] + t, sample_end=self.obs["now"] + t)
        self.assertEqual(len(self.ecs.calls), 2)

    def test_deadline_fallback_uses_regular_fargate_once(self):
        args = {
            "cluster": "approved",
            "taskDefinition": "verify:5",
            "count": 1,
            "capacityProviderStrategy": [{"capacityProvider": "FARGATE_SPOT", "weight": 1}],
        }
        self.ecs.response = {"tasks": [], "failures": [{"reason": "capacity"}]}
        for elapsed in (0, 300, 3600):
            now = self.obs["now"] + elapsed
            obs = {**self.obs, "now": now, "sample_end": now, "oldest_seconds": 590}
            run_tick(
                self.store,
                self.ecs,
                copy.deepcopy(self.store.data),
                obs,
                args,
                [1000000] * 3,
                True,
                clock=lambda: now,
            )
        self.assertEqual([r.get("launchType") for r in self.ecs.calls], [None, "FARGATE", None])
        self.assertNotIn("capacityProviderStrategy", self.ecs.calls[1])

    def test_stop_settles_failed_task_once(self):
        self.tick()
        start = datetime.now(timezone.utc)
        self.ecs.describe = {
            "tasks": [
                {
                    "taskArn": "own-task",
                    "lastStatus": "STOPPED",
                    "containers": [{"exitCode": 1}],
                    "pullStartedAt": start,
                    "stoppedAt": start + timedelta(seconds=75),
                }
            ]
        }
        with patch("controller.hourly_tariff", return_value=D(10)):
            self.tick(now=self.obs["now"] + 300, backlog=0)
        record = next(iter(self.store.data["tasks"].values()))
        self.assertFalse(record["success"])
        budgets = copy.deepcopy(self.store.data["periods"])
        self.assertLess(record["estimated_micros"], record["reserved_micros"])
        self.tick(now=self.obs["now"] + 300, backlog=0)
        self.assertEqual(self.store.data["periods"], budgets)

    def test_lease_cas_takeover(self):
        class DB:
            row = {}

            def get_item(self, **_):
                return {"Item": self.row}

            def put_item(self, **kw):
                old = kw.get("ExpressionAttributeValues", {})
                if self.row:
                    if self.row["version"] != old[":v"]:
                        raise RuntimeError("version mismatch")
                    if ":o" in old and (
                        self.row["owner"] != old[":o"] or int(self.row["until"]["N"]) <= int(old[":n"]["N"])
                    ):
                        raise RuntimeError("lease lost")
                self.row = kw["Item"]

        db = DB()
        a, b = State(db, "s", "first"), State(db, "s", "second")
        data = a.acquire(1000)
        self.assertIsNone(b.acquire(1001))
        self.assertIsNotNone(b.acquire(1060))
        with self.assertRaises(RuntimeError):
            a.save(data, 1061)

    def test_budgets_zero_and_local_midnight(self):
        result = run_tick(
            self.store,
            self.ecs,
            self.store.data,
            self.obs,
            {"cluster": "x"},
            [0] * 3,
            True,
            clock=lambda: 3000000,
        )
        self.assertEqual(result["starts"], 0)
        self.assertEqual(period_keys(0), ["1970-01-01T09", "1970-01-01", "1970-01"])

    def test_task_cost_floor_extra_storage_and_unknown_fixed_cost(self):
        self.assertEqual(compute_cost(PRICES, 0.1, 1, 3), compute_cost(PRICES, 60, 1, 3))
        self.assertGreater(compute_cost(PRICES, 61, 1, 3, 22), compute_cost(PRICES, 61, 1, 3))
        report = ledger(
            PRICES,
            {
                "tasks": [],
                "source_kind": "assumptions",
                "period": "1h",
                "items": [{"category": "RDS", "quantity": None, "rate": "rds_hour"}],
            },
        )
        self.assertIsNone(report["total"])

    def test_forecast_digest_and_time_boundary(self):
        model = fit([(i * 300, i % 5) for i in range(80)])
        r = Forecast(model)
        self.assertIsNone(r.estimate(model["end"], [1] * 12))
        self.assertIsNone(r.estimate(model["end"] + 300, [None] * 12))
        self.assertGreaterEqual(r.estimate(model["end"] + 300, [1] * 12), 0)
        model["end"] += 300
        with self.assertRaises(ValueError):
            Forecast(model)

    def test_observed_buckets_loaded_only_for_matching_fresh_queue(self):
        from tempfile import TemporaryDirectory

        q = "https://sqs.ap-northeast-2.amazonaws.com/example/work"
        points = [
            {"Timestamp": datetime.fromtimestamp(i * 300, timezone.utc), "Sum": 4.0} for i in range(1, 85)
        ]

        class CloudWatch:
            def get_metric_statistics(self, **kw):
                return {
                    "Datapoints": [p for p in points if kw["StartTime"] <= p["Timestamp"] < kw["EndTime"]]
                }

        rows = observed_counts(CloudWatch(), q, 0, 26000)
        self.assertEqual(rows[0], (600, 4))
        self.assertEqual(len(rows), 84)  # one missing starting bucket is not converted to zero
        model = fit(rows, source={"kind": "cloudwatch_sqs", "queue_sha256": dataset_id(q)})
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "forecast-model.json"
            path.write_text(json.dumps(model))
            loaded = load_model(path)
            self.assertTrue(loaded.ready_for_queue(q, 26000, 0, 28))
            self.assertFalse(loaded.ready_for_queue(q + "-other", 26000, 0, 28))
            self.assertFalse(loaded.ready_for_queue(q, 26000 + 40 * 86400, 0, 28))
            self.assertIsNotNone(loaded.estimate(26000, [4] * 12))
            model["samples"][0][1] = 6
            path.write_text(json.dumps(model))
            self.assertIsNone(load_model(path))
            path.write_text("[]")
            self.assertIsNone(load_model(path))
        self.assertFalse(Forecast(fit(rows)).ready_for_queue(q, 26000, 0, 28))

    def test_optional_metrics_error_keeps_observed_queue_rules(self):
        def fail(**kw):
            raise TimeoutError()

        cw = SimpleNamespace(get_metric_statistics=fail)
        sqs = SimpleNamespace(
            get_queue_attributes=lambda **kw: {
                "Attributes": {
                    "ApproximateNumberOfMessages": "1",
                    "ApproximateNumberOfMessagesNotVisible": "0",
                }
            }
        )
        obs, prediction = sample(sqs, cw, "queue", self.obs["now"])
        self.assertIsNone(prediction)
        self.assertEqual(len(obs["metric_errors"]), 2)
        self.assertEqual(decide({**obs, "running": 2, "pending": 0, "start_allowance": 2})["target"], 2)

    def test_task_scope_and_stack_defaults(self):
        stack = definition()
        self.assertEqual(stack["Parameters"]["Schedule"]["Default"], "DISABLED")
        self.assertEqual(stack["Parameters"]["Mode"]["Default"], "shadow")
        actions = json.dumps(stack["Resources"]["ControllerRole"])
        for action in ("UpdateService", "StopTask", "autoscaling", "GetCostAndUsage"):
            self.assertNotIn(action, actions)
        self.assertNotIn("AWS::ECS::Service", json.dumps(stack))


class BillingTest(unittest.TestCase):
    def test_once_per_utc_day_and_scope_matched_reconciliation(self):
        from tempfile import TemporaryDirectory

        now = datetime(2026, 11, 3, tzinfo=timezone.utc)
        calls = []

        def fetch(**args):
            calls.append(args)
            day = "01" if len(calls) == 1 else "02"
            period = {"Start": "2026-11-" + day, "End": "2026-11-" + ("02" if day == "01" else "03")}
            response = {
                "ResultsByTime": [
                    {
                        "TimePeriod": period,
                        "Estimated": True,
                        "Groups": [
                            {
                                "Keys": ["EC2"],
                                "Metrics": {"UnblendedCost": {"Amount": "0.50", "Unit": "USD"}},
                            }
                        ],
                    }
                ]
            }
            if len(calls) == 1:
                response["NextPageToken"] = "second"
            return response

        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "billing.sqlite"
            ce = SimpleNamespace(get_cost_and_usage=fetch)
            result = billing_snapshot(ce, "test", path, now)
            self.assertEqual(billing_snapshot(ce, "test", path, now), result)
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[1]["NextPageToken"], "second")
        usage = {"period": "two days", "source_kind": "fixture", "items": [], "tasks": []}
        self.assertIsNone(build(usage, billing=result)["billing"]["billed_minus_ledger_usd"])
        usage["billing_comparison"] = {
            "scope": "Project=DriveMate",
            "timezone": "UTC",
            "start": "2026-11-01",
            "end": "2026-11-03",
        }
        self.assertEqual(build(usage, billing=result)["billing"]["billed_minus_ledger_usd"], "1.00")

    def test_paid_page_limit(self):
        from tempfile import TemporaryDirectory

        calls = []

        def next_page(**_):
            calls.append(True)
            return {"ResultsByTime": [], "NextPageToken": "more"}

        with TemporaryDirectory() as tmp:
            for _ in range(2):
                with self.assertRaises(RuntimeError):
                    billing_snapshot(
                        SimpleNamespace(get_cost_and_usage=next_page),
                        "test",
                        Path(tmp) / "db",
                        datetime(2026, 11, 1, tzinfo=timezone.utc),
                        page_limit=1,
                    )
        self.assertEqual(len(calls), 1)

    def test_daily_export_reconciliation(self):
        usage = {
            "period": "two UTC days",
            "source_kind": "fixture",
            "items": [],
            "tasks": [],
            "billing_comparison": {
                "scope": "Project=DriveMate",
                "timezone": "UTC",
                "start": "2026-11-30",
                "end": "2026-12-02",
            },
        }

        def period(start, end, currency="USD"):
            return {
                "TimePeriod": {"Start": start, "End": end},
                "Estimated": False,
                "Groups": [
                    {
                        "Keys": ["Example Service"],
                        "Metrics": {"UnblendedCost": {"Amount": "0.25", "Unit": currency}},
                    }
                ],
            }

        first = period("2026-11-30", "2026-12-01")
        second = period("2026-12-01", "2026-12-02")
        empty_day = {**second, "Groups": []}
        for name, periods, delta in [
            ("out of order", [second, first], "0.50"),
            ("no charges on one day", [empty_day, first], "0.25"),
            ("spans days", [period("2026-11-30", "2026-12-20"), second], None),
            ("duplicate", [first, first, second], None),
            ("gap", [first, period("2026-12-02", "2026-12-03")], None),
            ("missing final day", [first], None),
            ("wrong range of same length", [second, period("2026-12-02", "2026-12-03")], None),
            ("empty export", [], None),
            ("invalid date", [first, period("2026-12-01", "unknown")], None),
            ("non-USD", [period("2026-11-30", "2026-12-01", "EUR"), empty_day], None),
            ("mixed currencies", [first, period("2026-12-01", "2026-12-02", "EUR")], None),
        ]:
            with self.subTest(name):
                billing = {"ResultsByTime": periods}
                self.assertEqual(build(usage, billing=billing)["billing"]["billed_minus_ledger_usd"], delta)
        complete = {"ResultsByTime": [first, second]}
        for adjustment in ({"scope": "another-project"}, {"timezone": "Asia/Seoul"}, {"end": None}):
            comparison = {**usage["billing_comparison"], **adjustment}
            with self.subTest(comparison):
                result = build({**usage, "billing_comparison": comparison}, billing=complete)["billing"]
                self.assertIsNone(result["billed_minus_ledger_usd"])
        unknown = {"category": "metering missing", "quantity": None, "rate": None}
        result = build({**usage, "items": [unknown]}, billing=complete)["billing"]
        self.assertIsNone(result["billed_minus_ledger_usd"])
        self.assertEqual(result["tagged_subtotal_usd"], "0.50")
        partial = {"ResultsByTime": [first, second], "NextPageToken": "more"}
        incomplete = build(usage, billing=partial)["billing"]
        self.assertIsNone(incomplete["billed_minus_ledger_usd"])
        self.assertIsNone(incomplete["tagged_subtotal_usd"])
        duplicate = build(usage, billing={"ResultsByTime": [first, first]})["billing"]
        self.assertIsNone(duplicate["tagged_subtotal_usd"])


class WorkerTest(unittest.TestCase):
    def test_verified_report_conditional_and_mismatch(self):
        report = {
            "run_id": "example",
            "schema_version": "drivemate-cycle-v1",
            "status": "completed",
            "production_promoted": False,
            "price_kind": "auction_award",
            "quality": {"raw_rows": 7, "excluded_rows": 3, "clean_rows": 4},
        }
        raw = json.dumps(report).encode()
        put = []
        s3 = SimpleNamespace(
            get_object=lambda **k: {"Body": io.BytesIO(raw)}, put_object=lambda **kw: put.append(kw)
        )
        job = {"run_id": "example", "sha256": hashlib.sha256(raw).hexdigest()}
        verify(s3, "bucket", json.dumps(job))
        self.assertEqual(put[0]["IfNoneMatch"], "*")
        self.assertTrue(put[0]["Key"].startswith("data/finops/verified/v1/example/"))
        for invalid in (
            {**job, "run_id": "../private"},
            {**job, "sha256": "0" * 64},
            {**job, "token": "unexpected"},
        ):
            with self.assertRaises(ValueError):
                verify(s3, "bucket", json.dumps(invalid))
        self.assertEqual(len(put), 1)


if __name__ == "__main__":
    unittest.main()
