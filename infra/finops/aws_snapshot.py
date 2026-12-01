"""Read-only AWS inventory and optional once-daily, page-limited tagged billing snapshot."""

import argparse
import csv
import hashlib
import json
import os
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path


def billing_snapshot(ce, account, cache, now, page_limit=3):
    # One claim per account per UTC date. Commit before each external request. An
    # ambiguous interrupted read cannot cause another paid scan on the same date.
    today = now.date()
    if today.day == 1:
        start = (today - timedelta(days=1)).replace(day=1)
    else:
        start = today.replace(day=1)
    db = sqlite3.connect(cache, timeout=5)
    try:
        db.execute(
            "CREATE TABLE IF NOT EXISTS daily (account TEXT, day TEXT, pages INTEGER, response TEXT, PRIMARY KEY(account,day))"
        )
        with db:
            claim = db.execute("INSERT OR IGNORE INTO daily VALUES (?, ?, 0, NULL)", (account, str(today)))
        if not claim.rowcount:
            row = db.execute(
                "SELECT response FROM daily WHERE account=? AND day=?", (account, str(today))
            ).fetchone()
            if row and row[0]:
                return json.loads(row[0])
            raise RuntimeError(
                "Today's billing scan is pending or incomplete; inspect the cache next UTC day"
            )
        args = {
            "TimePeriod": {"Start": str(start), "End": str(today)},
            "Granularity": "DAILY",
            "Metrics": ["UnblendedCost"],
            "GroupBy": [{"Type": "DIMENSION", "Key": "SERVICE"}],
            "Filter": {
                "And": [
                    {"Tags": {"Key": "Project", "Values": ["DriveMate"]}},
                    {"Dimensions": {"Key": "LINKED_ACCOUNT", "Values": [account]}},
                ]
            },
        }
        combined = {}
        for page in range(1, page_limit + 1):
            with db:
                db.execute(
                    "UPDATE daily SET pages=? WHERE account=? AND day=?", (page, account, str(today))
                )
            result = ce.get_cost_and_usage(**args)
            for period in result["ResultsByTime"]:
                key = period["TimePeriod"]["Start"]
                if key not in combined:
                    combined[key] = {**period, "Groups": []}
                combined[key]["Groups"].extend(period["Groups"])
            if not result.get("NextPageToken"):
                snapshot = {
                    "ResultsByTime": [combined[k] for k in sorted(combined)],
                    "as_of_utc": now.isoformat(),
                    "api_pages": page,
                    "metric": "UnblendedCost",
                }
                with db:
                    db.execute(
                        "UPDATE daily SET response=? WHERE account=? AND day=?",
                        (json.dumps(snapshot), account, str(today)),
                    )
                return snapshot
            args["NextPageToken"] = result["NextPageToken"]
        raise RuntimeError("Page budget reached; incomplete billing data withheld")
    finally:
        db.close()


def inventory(ecs, elb, rds, cluster, service, balancer, database):
    response = ecs.describe_services(cluster=cluster, services=[service])
    if response.get("failures") or len(response["services"]) != 1:
        raise ValueError("service unavailable")
    svc = response["services"][0]
    task = ecs.describe_task_definition(taskDefinition=svc["taskDefinition"])["taskDefinition"]
    lb = elb.describe_load_balancers(LoadBalancerArns=[balancer])["LoadBalancers"][0]
    db = rds.describe_db_instances(DBInstanceIdentifier=database)["DBInstances"][0]
    return {
        "source_kind": "AWS read-only configuration snapshot",
        "api": {
            "vcpu": int(task["cpu"]) / 1024,
            "gib": int(task["memory"]) / 1024,
            "architecture": task.get("runtimePlatform", {}).get("cpuArchitecture", "X86_64"),
            "desired": svc["desiredCount"],
            "running": svc["runningCount"],
            "pending": svc["pendingCount"],
            "public_ipv4": svc["networkConfiguration"]["awsvpcConfiguration"].get("assignPublicIp"),
        },
        "load_balancer": {"type": lb["Type"], "scheme": lb["Scheme"], "state": lb["State"]["Code"]},
        "database": {
            "class": db["DBInstanceClass"],
            "storage_gib": db["AllocatedStorage"],
            "storage_type": db["StorageType"],
            "engine": db["Engine"],
            "multi_az": db["MultiAZ"],
            "status": db["DBInstanceStatus"],
            "backup_retention_days": db["BackupRetentionPeriod"],
        },
    }


if __name__ == "__main__":
    import boto3
    from botocore.config import Config

    parser = argparse.ArgumentParser()
    parser.add_argument("--region", default="ap-northeast-2")
    group = parser.add_subparsers(dest="action", required=True)
    resources = group.add_parser("inventory")
    for arg in ("cluster", "service", "balancer-arn", "db-id"):
        resources.add_argument("--" + arg, required=True)
    arrivals = group.add_parser("arrivals")
    arrivals.add_argument("--queue-url", required=True)
    arrivals.add_argument("--days", type=int, choices=range(14, 43), default=21, metavar="14..42")
    arrivals.add_argument("--csv", type=Path, required=True)
    billing = group.add_parser("billing")
    billing.add_argument("--private-cache", type=Path, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    now = datetime.now(timezone.utc)

    def client(name):
        region = "us-east-1" if name == "ce" else args.region
        return boto3.client(
            name,
            region_name=region,
            config=Config(connect_timeout=3, read_timeout=15, retries={"total_max_attempts": 1}),
        )

    if args.action == "billing":
        account = client("sts").get_caller_identity()["Account"]
        result = billing_snapshot(client("ce"), account, args.private_cache, now)
    elif args.action == "arrivals":
        from forecast import dataset_id, observed_counts

        attributes = client("sqs").get_queue_attributes(
            QueueUrl=args.queue_url, AttributeNames=["QueueArn"]
        )
        arn_parts = attributes["Attributes"]["QueueArn"].split(":")
        if (
            arn_parts[3] != args.region
            or arn_parts[4] != client("sts").get_caller_identity()["Account"]
            or arn_parts[5] != args.queue_url.rsplit("/", 1)[-1]
        ):
            parser.error("use metrics credentials for the same queue account and region")
        end = int(now.timestamp()) // 300 * 300
        start = end - args.days * 86400
        rows = observed_counts(client("cloudwatch"), args.queue_url, start, end)
        with args.csv.open("w", newline="") as output:
            writer = csv.writer(output)
            writer.writerow(["bucket_end_epoch", "valid_arrivals"])
            writer.writerows(rows)
        result = {
            "kind": "cloudwatch_sqs",
            "metric": "NumberOfMessagesSent",
            "region": args.region,
            "queue_sha256": dataset_id(args.queue_url),
            "expected_buckets": args.days * 288,
            "observed_buckets": len(rows),
            "bucket_seconds": 300,
            "start": start,
            "end": end,
            "csv_sha256": hashlib.sha256(args.csv.read_bytes()).hexdigest(),
        }
    else:
        result = inventory(
            client("ecs"),
            client("elbv2"),
            client("rds"),
            args.cluster,
            args.service,
            args.balancer_arn,
            args.db_id,
        )
        result["as_of_utc"] = now.isoformat()
    print(json.dumps(result, indent=2))
