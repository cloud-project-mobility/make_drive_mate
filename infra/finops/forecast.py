"""Small nearest-neighbour quantile regressor for contiguous five-minute arrival counts."""

import hashlib
import json
import math
from collections import defaultdict
from datetime import datetime, timedelta, timezone

KST = timezone(timedelta(hours=9))
TICK = 300


def features(now, counts):
    """Only completed buckets at or before now may enter the feature vector."""
    dt = datetime.fromtimestamp(now, KST)
    angle = 2 * math.pi * (dt.hour * 60 + dt.minute) / 1440
    return (
        math.sin(angle),
        math.cos(angle),
        float(dt.weekday() >= 5),
        math.log1p(counts[-1]),
        math.log1p(sum(counts[-3:]) / 3),
        math.log1p(sum(counts[-12:]) / 12),
    )


def quantile(values, q):
    return sorted(values)[max(0, math.ceil(q * len(values)) - 1)]


def dataset_id(queue_url):
    return hashlib.sha256(queue_url.encode()).hexdigest()


def observed_counts(client, queue_url, start, end):
    """CloudWatch labels by bucket start; model data always labels by bucket end."""
    result = {}
    for first in range(start, end, 5 * 86400):
        last = min(end, first + 5 * 86400)
        response = client.get_metric_statistics(
            Namespace="AWS/SQS",
            MetricName="NumberOfMessagesSent",
            Dimensions=[{"Name": "QueueName", "Value": queue_url.rsplit("/", 1)[-1]}],
            StartTime=datetime.fromtimestamp(first, timezone.utc),
            EndTime=datetime.fromtimestamp(last, timezone.utc),
            Period=TICK,
            Statistics=["Sum"],
        )
        for point in response["Datapoints"]:
            timestamp = int(point["Timestamp"].timestamp())
            count = point["Sum"]
            if first <= timestamp < last and timestamp % TICK == 0 and count >= 0 and int(count) == count:
                result[timestamp + TICK] = int(count)
    return sorted(result.items())


def fit(rows, horizon=1, source=None):
    """Rows are unique closed-bucket (epoch, valid arrivals) pairs. Gaps split segments."""
    samples = []
    history = []
    for i, (when, count) in enumerate(rows):
        if type(count) is not int or count < 0 or when % TICK or (i and when <= rows[i - 1][0]):
            raise ValueError("invalid closed bucket")
        if i and when - rows[i - 1][0] != TICK:
            history = []
        history.append(count)
        end = i + horizon
        if len(history) >= 12 and end < len(rows) and rows[end][0] == when + horizon * TICK:
            label = sum(n for _, n in rows[i + 1 : end + 1]) / horizon
            samples.append([features(when, history), label])
    if not samples:
        raise ValueError("insufficient contiguous training history")
    body = {
        "version": "knn-q90-v1",
        "start": rows[0][0],
        "end": rows[-1][0],
        "source": source or {"kind": "synthetic"},
        "buckets": len(rows),
        "horizon_ticks": horizon,
        "samples": samples,
    }
    body["sha256"] = hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()
    return body


class Forecast:
    def __init__(self, model):
        if not isinstance(model, dict) or not isinstance(model.get("source"), dict):
            raise ValueError("invalid forecast document")
        self.model = model
        body = {k: v for k, v in model.items() if k != "sha256"}
        if hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest() != model["sha256"]:
            raise ValueError("forecast digest mismatch")
        if (
            model["version"] != "knn-q90-v1"
            or model["horizon_ticks"] not in (1, 6, 12)
            or not 0 < model["buckets"]
            or not model["start"] < model["end"]
        ):
            raise ValueError("invalid forecast metadata")
        self.index = defaultdict(list)
        for vector, target in model["samples"]:
            if (
                len(vector) != 6
                or not all(math.isfinite(v) for v in vector)
                or vector[2] not in (0.0, 1.0)
                or not math.isfinite(target)
                or target < 0
            ):
                raise ValueError("invalid training example")
            self.index[int(vector[2])].append((vector, target))

    def ready_for_queue(self, queue_url, end, min_days, max_age_days):
        source = self.model.get("source", {})
        return (
            source.get("kind") == "cloudwatch_sqs"
            and source.get("queue_sha256") == dataset_id(queue_url)
            and self.model["horizon_ticks"] == 1
            and self.model["buckets"] >= min_days * 288
            and 0 <= end - self.model["end"] <= max_age_days * 86400
        )

    def estimate(self, when, counts):
        if (
            len(counts) < 12
            or when <= self.model["end"]
            or any(type(x) is not int or x < 0 for x in counts)
        ):
            return None
        x = features(when, counts)
        # Calendar distance bounds the search before comparing recent load.
        peers = self.index[int(x[2])]
        neighbors = [
            (4 * ((x[0] - v[0]) ** 2 + (x[1] - v[1]) ** 2) + sum((x[i] - v[i]) ** 2 for i in (3, 4, 5)), y)
            for v, y in peers
            if abs(x[0] - v[0]) < 0.4 and abs(x[1] - v[1]) < 0.4
        ]
        if len(neighbors) < 10:
            return None
        return quantile([y for _, y in sorted(neighbors)[:32]], 0.90) / TICK


def evaluate_holdout(rows, horizon):
    """Freeze training before the last three calendar days, score only complete windows."""
    cutoff = rows[-1][0] - 3 * 86400
    train = [row for row in rows if row[0] <= cutoff]
    model = Forecast(fit(train, horizon))
    # Historical reference bins only contain training targets available at the cutoff.
    hours = defaultdict(list)
    for i, (stamp, _) in enumerate(train[:-horizon]):
        if train[i + horizon][0] == stamp + horizon * TICK:
            hour = datetime.fromtimestamp(stamp, KST).hour
            hours[hour].append(sum(n for _, n in train[i + 1 : i + horizon + 1]) / horizon)
    scores = {name: [] for name in ("knn_q90", "ewma", "hour_q90")}
    for i in range(max(11, len(train)), len(rows) - horizon):
        when = rows[i][0]
        if rows[i - 11][0] != when - 11 * TICK or rows[i + horizon][0] != when + horizon * TICK:
            continue
        recent = [n for _, n in rows[i - 11 : i + 1]]
        estimate = model.estimate(when, recent)
        same_hour = hours[datetime.fromtimestamp(when, KST).hour]
        if estimate is None or not same_hour:
            continue
        actual = sum(n for _, n in rows[i + 1 : i + horizon + 1]) / horizon
        smooth = recent[0]
        for n in recent[1:]:
            smooth = 0.3 * n + 0.7 * smooth
        for name, guess in (
            ("knn_q90", estimate * TICK),
            ("ewma", smooth),
            ("hour_q90", quantile(same_hour, 0.9)),
        ):
            scores[name].append((max(0.9 * (actual - guess), -0.1 * (actual - guess)), actual > guess))
    if not scores["knn_q90"]:
        raise ValueError("no comparable complete holdout windows")
    return {
        "train_end_epoch": train[-1][0],
        "evaluation_end_epoch": rows[-1][0],
        "windows": len(scores["knn_q90"]),
        "scores": {
            name: {
                "pinball_loss": sum(loss for loss, _ in values) / len(values),
                "exceedance": sum(above for _, above in values) / len(values),
            }
            for name, values in scores.items()
        },
    }


if __name__ == "__main__":
    import argparse
    import csv
    from pathlib import Path

    parser = argparse.ArgumentParser(description="Fit a pinned model from completed queue buckets")
    parser.add_argument("csv", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--horizon-ticks", type=int, choices=(1, 6, 12), default=1)
    parser.add_argument(
        "--source", required=True, type=Path, help="Metadata emitted by aws_snapshot arrivals"
    )
    args = parser.parse_args()
    with args.csv.open(newline="") as stream:
        reader = csv.DictReader(stream)
        if reader.fieldnames != ["bucket_end_epoch", "valid_arrivals"]:
            parser.error("expected only bucket_end_epoch,valid_arrivals")
        rows = [(int(row["bucket_end_epoch"]), int(row["valid_arrivals"])) for row in reader]
    source = json.loads(args.source.read_text())
    if (
        source.get("kind") != "cloudwatch_sqs"
        or source.get("csv_sha256") != hashlib.sha256(args.csv.read_bytes()).hexdigest()
        or source.get("observed_buckets") != len(rows)
    ):
        parser.error("source metadata and observed arrivals do not match")
    if not rows:
        parser.error("no observed arrivals")
    source["holdout"] = evaluate_holdout(rows, args.horizon_ticks)
    args.output.write_text(json.dumps(fit(rows, args.horizon_ticks, source), separators=(",", ":")) + "\n")
