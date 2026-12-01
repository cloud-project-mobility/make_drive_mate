"""Consume one logical daily refresh with bounded calls and fenced S3 publication."""

from __future__ import annotations

import argparse
import fcntl
import json
import os
import re
import signal
import sys
import threading
from dataclasses import dataclass
from datetime import datetime, timezone
from urllib.parse import unquote
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend/scripts"))
import onbid_daily as daily

PREFIX = "data/cycles"
VISIBILITY_SECONDS = 900
JOB_TIMEOUT_SECONDS = 1800
HEARTBEAT_SECONDS = 60
KST = ZoneInfo("Asia/Seoul")


def log(event, **values):
    print(json.dumps({"event": event, **values}, ensure_ascii=False), flush=True)


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate message keys are not accepted.")
        result[key] = value
    return result


def validate_message(message):
    body = message.get("Body")
    if not isinstance(body, str) or len(body.encode()) > 1024:
        raise ValueError("Unsupported refresh message size.")
    value = json.loads(body, object_pairs_hook=unique_object)
    if not isinstance(value, dict) or value.get("kind") != "refresh" or type(value.get("schema_version")) is not int:
        raise ValueError("Unsupported refresh request.")
    if value["schema_version"] == 2 and set(value) == {"kind", "schema_version", "scheduled_at"}:
        stamp = datetime.fromisoformat(value["scheduled_at"])
        if stamp.utcoffset() is None:
            raise ValueError("Scheduled time requires a timezone.")
    elif value["schema_version"] == 1 and set(value) == {"kind", "schema_version"}:
        # Preserve queued legacy work across migration using the trusted SQS send time.
        stamp = datetime.fromtimestamp(int(message["Attributes"]["SentTimestamp"])/1000, timezone.utc)
    else:
        raise ValueError("Unsupported refresh request.")
    if not isinstance(message.get("ReceiptHandle"), str) or not message["ReceiptHandle"]:
        raise ValueError("Missing message receipt.")
    day = stamp.astimezone(KST).date()
    if day > datetime.now(KST).date():
        raise ValueError("Future refresh requests are unsupported.")
    return day


@dataclass(frozen=True)
class Settings:
    region: str
    queue_url: str
    bucket: str
    repo_root: Path
    output_root: Path
    secret_arn: str | None = None
    kms_key: str | None = None

    @classmethod
    def from_env(cls):
        region = os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION", "")
        queue = os.environ.get("DRIVEMATE_CYCLE_QUEUE_URL", "")
        bucket = os.environ.get("DRIVEMATE_DATA_BUCKET", "")
        if not re.fullmatch(r"[a-z]{2}(?:-[a-z]+)+-\d", region):
            raise ValueError("Configure an AWS region.")
        if not re.fullmatch(r"https://sqs\." + re.escape(region) + r"\.amazonaws\.com/\d{12}/[A-Za-z0-9_-]+", queue):
            raise ValueError("Configure the regional standard SQS queue URL.")
        if not re.fullmatch(r"[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]", bucket):
            raise ValueError("Configure a valid private S3 data bucket.")
        repo = Path(os.environ.get("DRIVEMATE_REPO_ROOT", str(Path(__file__).resolve().parents[2])))
        output = Path(os.environ.get("DRIVEMATE_CYCLE_OUTPUT_ROOT", str(repo / "backend/data/onbid/pipeline")))
        return cls(region, queue, bucket, repo, output,
                   os.environ.get("DRIVEMATE_ONBID_SECRET_ARN"), os.environ.get("DRIVEMATE_DATA_KMS_KEY_ARN"))


class AwsAdapter:
    def __init__(self, settings):
        import boto3
        from botocore.config import Config

        session = boto3.Session(region_name=settings.region)
        configuration = Config(connect_timeout=5, read_timeout=35,
                               retries={"total_max_attempts": 3, "mode": "standard"})
        self.s3 = session.client("s3", config=configuration)
        self.sqs = session.client("sqs", config=configuration)
        self.secrets = session.client("secretsmanager", config=configuration)
        self.settings = settings
        self.encryption = {"ServerSideEncryption": "AES256"}
        if settings.kms_key:
            self.encryption = {"ServerSideEncryption": "aws:kms", "SSEKMSKeyId": settings.kms_key}

    def verify_queue(self):
        response = self.sqs.get_queue_attributes(QueueUrl=self.settings.queue_url,
                                                 AttributeNames=["RedrivePolicy"])
        policy = json.loads(response.get("Attributes", {}).get("RedrivePolicy", "{}"))
        if int(policy.get("maxReceiveCount", 0)) != 6 or not policy.get("deadLetterTargetArn"):
            raise ValueError("Configure a dead-letter queue with maxReceiveCount six.")

    def bytes(self, key, limit):
        response = self.s3.get_object(Bucket=self.settings.bucket, Key=key)
        with response["Body"] as body:
            raw = body.read(limit + 1)
        if len(raw) > limit:
            raise daily.RefreshError("archive_limit")
        return raw

    def read_head(self):
        # A worker with prefix-restricted ListBucket cannot rely on GET returning 404.
        key = daily.HEAD
        listing = self.s3.list_objects_v2(Bucket=self.settings.bucket, Prefix=key, MaxKeys=1)
        if not any(item.get("Key") == key for item in listing.get("Contents", [])):
            return None, None
        response = self.s3.get_object(Bucket=self.settings.bucket, Key=key)
        with response["Body"] as body:
            content = body.read(1024 * 1024 + 1)
        if len(content) > 1024 * 1024:
            raise daily.RefreshError("head_limit")
        return response["ETag"], json.loads(content)

    def conditional_put(self, key, raw, condition):
        from botocore.exceptions import ClientError
        try:
            return self.s3.put_object(Bucket=self.settings.bucket, Key=key, Body=raw,
                                      **self.encryption, **condition)["ETag"]
        except ClientError as error:
            if error.response["ResponseMetadata"]["HTTPStatusCode"] in (409, 412):
                raise daily.Conflict("etag_changed") from None
            raise

    def create(self, key, raw):
        try:
            self.conditional_put(key, raw, {"IfNoneMatch": "*"})
        except daily.Conflict:
            # Caller verifies the existing object's bytes against its content address.
            pass

    def cas(self, etag, value):
        condition = {"IfMatch": etag} if etag is not None else {"IfNoneMatch": "*"}
        return self.conditional_put(daily.HEAD, daily.encode(value), condition)

    def receive(self):
        return self.sqs.receive_message(
            QueueUrl=self.settings.queue_url, MaxNumberOfMessages=1, WaitTimeSeconds=20,
            VisibilityTimeout=VISIBILITY_SECONDS,
            MessageSystemAttributeNames=["ApproximateReceiveCount", "SentTimestamp"],
        ).get("Messages", [])

    def extend(self, receipt):
        self.sqs.change_message_visibility(QueueUrl=self.settings.queue_url, ReceiptHandle=receipt,
                                           VisibilityTimeout=VISIBILITY_SECONDS)

    def delete(self, receipt):
        self.sqs.delete_message(QueueUrl=self.settings.queue_url, ReceiptHandle=receipt)

    def onbid_key(self):
        key = os.environ.get("ONBID_SERVICE_KEY", "")
        if not key and self.settings.secret_arn:
            result = self.secrets.get_secret_value(SecretId=self.settings.secret_arn)
            secret = result.get("SecretString", "")
            values = json.loads(secret)
            key = values.get("ONBID_SERVICE_KEY", "")
        if not isinstance(key, str) or not key.strip() or re.search(r"\s", key):
            raise ValueError("The Onbid secret is missing or invalid.")
        return unquote(key)


class Heartbeat:
    def __init__(self, adapter, receipt):
        self.adapter, self.receipt = adapter, receipt
        self.stop = threading.Event()
        self.failed = threading.Event()
        self.thread = threading.Thread(target=self._run, daemon=True)

    def _run(self):
        while not self.stop.wait(HEARTBEAT_SECONDS):
            try:
                self.adapter.extend(self.receipt)
            except Exception:
                self.failed.set()
                return

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_args):
        self.stop.set()
        self.thread.join(timeout=40)

    def check(self):
        if self.failed.is_set():
            raise RuntimeError("The message lease could not be renewed.")


def process_message(message, adapter, fetch, stopping=None):
    day = validate_message(message)
    receipt = message["ReceiptHandle"]
    with Heartbeat(adapter, receipt) as heartbeat:
        def guard():
            heartbeat.check()
            if stopping and stopping.is_set():
                raise RuntimeError("worker_draining")
        result = daily.Refresh(adapter, day, guard).run(fetch)
        guard()
        adapter.delete(receipt)
        return {"status": result, "business_date": day.isoformat()}


class JobDeadline(RuntimeError):
    pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--once", action="store_true", help="Poll once; useful for a controlled service check.")
    action.add_argument("--rollback-manifest", metavar="SHA256",
                        help="Restore the verified predecessor if this exact daily manifest is still active.")
    action.add_argument("--bootstrap-history", type=Path, metavar="MANIFEST",
                        help="Stage a verified original Onbid collection for the next live refresh.")
    action.add_argument("--discard-history-seed", metavar="INPUT_SHA256",
                        help="Remove only the matching unconsumed historical seed.")
    parser.add_argument("--manifest-sha256", help="Independent trusted digest of the original collection manifest.")
    parser.add_argument("--local-history-store", type=Path, help="Offline destination for a bootstrap rehearsal.")
    args = parser.parse_args()
    if bool(args.bootstrap_history) != bool(args.manifest_sha256) or (
            args.local_history_store and not (args.bootstrap_history or args.discard_history_seed)):
        parser.error("--bootstrap-history requires --manifest-sha256; local storage applies only to history actions.")
    os.umask(0o077)
    stop = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_args: stop.set())
    signal.signal(signal.SIGINT, lambda *_args: stop.set())

    def deadline(*_args):
        raise JobDeadline("The refresh job exceeded its timeout.")

    signal.signal(signal.SIGALRM, deadline)
    try:
        if args.bootstrap_history or args.discard_history_seed:
            import onbid_history
            signal.signal(signal.SIGTERM, deadline)
            signal.signal(signal.SIGINT, deadline)
            if args.local_history_store:
                from replay_daily import LocalStore
                store = LocalStore(args.local_history_store)
            else:
                store = AwsAdapter(Settings.from_env())
            signal.alarm(JOB_TIMEOUT_SECONDS)
            if args.bootstrap_history:
                status = onbid_history.stage(store, args.bootstrap_history, args.manifest_sha256)
            else:
                status = onbid_history.discard(store, args.discard_history_seed)
            log("daily_history", status=status, input_sha256=args.manifest_sha256 or args.discard_history_seed)
            return 0
        settings = Settings.from_env()
        if args.rollback_manifest:
            if not re.fullmatch(r"[a-f0-9]{64}", args.rollback_manifest):
                raise ValueError("Expected a SHA256.")
            previous = daily.rollback(AwsAdapter(settings), args.rollback_manifest)
            log("daily_pointer_restored", manifest_sha256=previous)
            return 0
        settings.output_root.mkdir(parents=True, exist_ok=True)
        with (settings.output_root / ".sqs-worker.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            adapter = AwsAdapter(settings)
            adapter.verify_queue()
            while not stop.is_set():
                for message in adapter.receive():
                    signal.alarm(JOB_TIMEOUT_SECONDS)
                    try:
                        key = None
                        def fetch(first, last, page):
                            nonlocal key
                            if key is None:
                                key = adapter.onbid_key()
                            return daily.source_page(key, first, last, page)
                        result = process_message(message, adapter, fetch, stop)
                        log("cycle_result", **result)
                    except Exception as error:
                        details = {"reason": str(error)} if type(error) is daily.RefreshError else {}
                        log("cycle_failed", error_type=type(error).__name__, **details)
                        if args.once:
                            return 1
                    finally:
                        signal.alarm(0)
                if args.once:
                    break
        return 0
    except Exception as error:
        details = {"reason": str(error)} if type(error) is daily.RefreshError else {}
        log("worker_failed", error_type=type(error).__name__, **details)
        return 1


if __name__ == "__main__":
    sys.exit(main())
