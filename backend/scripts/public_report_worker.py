"""Bounded Fargate consumer for immutable public cycle summaries on a dedicated queue."""

import hashlib
import json
import os
import re
import signal
import sys
import time

MAX_REPORT = 1024 * 1024


def validate_job(body):
    job = json.loads(body)
    if not isinstance(job, dict) or set(job) != {"run_id", "sha256"}:
        raise ValueError("invalid job schema")
    if not isinstance(job["run_id"], str) or not re.fullmatch(
        r"[A-Za-z0-9_-]{1,96}", job["run_id"]
    ):
        raise ValueError("invalid run id")
    if not isinstance(job["sha256"], str) or not re.fullmatch(r"[0-9a-f]{64}", job["sha256"]):
        raise ValueError("invalid digest")
    return job


def verify(s3, bucket, body):
    job = validate_job(body)
    obj = s3.get_object(Bucket=bucket, Key=f"data/cycles/{job['run_id']}/summary.json")
    stream = obj["Body"]
    try:
        data = stream.read(MAX_REPORT + 1)
    finally:
        stream.close()
    if len(data) > MAX_REPORT or hashlib.sha256(data).hexdigest() != job["sha256"]:
        raise ValueError("unexpected aggregate content")
    value = json.loads(data)
    if (
        value.get("schema_version") != "drivemate-cycle-v1"
        or value.get("status") != "completed"
        or value.get("production_promoted") is not False
        or value.get("price_kind") != "auction_award"
        or value.get("run_id") != job["run_id"]
    ):
        raise ValueError("invalid aggregate provenance")
    quality = value["quality"]
    counts = [quality[k] for k in ("raw_rows", "clean_rows", "excluded_rows")]
    if any(type(n) is not int or n < 0 for n in counts) or counts[0] != counts[1] + counts[2]:
        raise ValueError("aggregate row totals disagree")
    receipt = json.dumps({**job, "audit_version": 1, "row_totals_match": True}, sort_keys=True)
    try:
        s3.put_object(
            Bucket=bucket,
            Key=f"data/finops/verified/v1/{job['run_id']}/{job['sha256']}.json",
            Body=receipt.encode(),
            ContentType="application/json",
            IfNoneMatch="*",
        )
    except Exception as error:
        if getattr(error, "response", {}).get("ResponseMetadata", {}).get("HTTPStatusCode") != 412:
            raise


def main():
    import boto3
    from botocore.config import Config

    config = Config(connect_timeout=3, read_timeout=25, retries={"total_max_attempts": 1})
    sqs, s3 = [boto3.client(service, config=config) for service in ("sqs", "s3")]
    queue, bucket = os.environ["VERIFY_QUEUE_URL"], os.environ["REPORT_BUCKET"]
    stopped = False

    def drain(*_):
        nonlocal stopped
        stopped = True

    # SIGTERM stops next delivery. SIGALRM provides a hard process lifetime.
    signal.signal(signal.SIGTERM, drain)
    lifetime = int(os.environ["WORKER_LIFETIME_SECONDS"])
    signal.alarm(lifetime)
    until = time.monotonic() + lifetime
    idle_poll = int(os.environ["IDLE_POLL_SECONDS"])
    while not stopped and time.monotonic() + 55 < until:
        response = sqs.receive_message(
            QueueUrl=queue, MaxNumberOfMessages=1, WaitTimeSeconds=idle_poll, VisibilityTimeout=90
        )
        messages = response.get("Messages", [])
        if not messages or stopped:
            break
        message = messages[0]
        verify(s3, bucket, message["Body"])
        sqs.delete_message(QueueUrl=queue, ReceiptHandle=message["ReceiptHandle"])


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("aggregate verification failed:", type(error).__name__, file=sys.stderr)
        sys.exit(1)
