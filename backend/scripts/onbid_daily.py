"""Incremental Onbid snapshots. The head's ETag fences every write, including publication."""

from __future__ import annotations

import gzip
import hashlib
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections import Counter
from datetime import date, datetime, timedelta
from pathlib import Path

import domestic_scope
import onbid_data as data

PREFIX = "data/cycles/daily/"
HEAD = PREFIX + "state.json"
SCHEMA = "onbid-daily-v1"
LOOKBACK_DAYS = 7
MAX_CALLS = 100
LEASE_SECONDS = 300
PAGE_BYTES = 16 * 1024 * 1024
SNAPSHOT_BYTES = 160 * 1024 * 1024
# KAMCO's bid result list catalogue, field pbctStatCd (15157252).
RESULT_CODES = {"0001", "0002", "0003", "0006", "0009", "0010", "0011", "0012"}


class Conflict(RuntimeError):
    """Another owner changed the head."""


class RefreshError(RuntimeError):
    """Safe operator-facing class of refresh failure."""


def encode(value):
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False
    ).encode()


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def blob(store, raw):
    checksum = digest(raw)
    key = PREFIX + "objects/" + checksum
    store.create(key, raw)
    if digest(store.bytes(key, len(raw))) != checksum:
        raise RefreshError("archive_checksum")
    return checksum


def load_blob(store, checksum, limit):
    if not re.fullmatch(r"[a-f0-9]{64}", checksum):
        raise RefreshError("invalid_manifest_reference")
    raw = store.bytes(PREFIX + "objects/" + checksum, limit)
    if digest(raw) != checksum:
        raise RefreshError("archive_checksum")
    return raw


def source_page(key, first, last, number):
    params = {
        "serviceKey": key,
        "resultType": "json",
        "pageNo": number,
        "numOfRows": 1000,
        "cltrTypeCd": "0002",
        "prptDivCd": data.PROPERTY_CODES,
        "dspsMthodCd": "0001",
        "opbdDtStart": first.strftime("%Y%m%d"),
        "opbdDtEnd": last.strftime("%Y%m%d"),
    }
    request = urllib.request.Request(
        data.ENDPOINT + "?" + urllib.parse.urlencode(params), headers={"Accept": "application/json"}
    )
    try:
        with urllib.request.build_opener(data.NoRedirect()).open(request, timeout=35) as response:
            raw = response.read(PAGE_BYTES + 1)
    except urllib.error.HTTPError as error:
        raise RefreshError(
            "source_rate_limited" if error.code == 429 else f"source_http_{error.code}"
        ) from None
    except (urllib.error.URLError, TimeoutError):
        raise RefreshError("source_connection") from None
    if len(raw) > PAGE_BYTES or key.encode() in raw:
        raise RefreshError("unsafe_source_page")
    return raw


def transform_version():
    return digest(
        b"".join(Path(module.__file__).read_bytes() for module in (data, domestic_scope))
        + Path(__file__).read_bytes()
    )


def unpack(store, checksum):
    from io import BytesIO

    packed = load_blob(store, checksum, SNAPSHOT_BYTES)
    with gzip.GzipFile(fileobj=BytesIO(packed)) as archive:
        raw = archive.read(SNAPSHOT_BYTES + 1)
    if len(raw) > SNAPSHOT_BYTES:
        raise RefreshError("snapshot_limit")
    return json.loads(raw)


def pack(store, obj):
    raw = encode(obj)
    if len(raw) > SNAPSHOT_BYTES:
        raise RefreshError("snapshot_limit")
    return blob(store, gzip.compress(raw, compresslevel=5, mtime=0))


def normalize(item, first, last):
    row = data.normalize_record(item, "", first, last)
    # These structural failures can turn active data into spurious tombstones.
    if not row["event_date"] or not first <= row["event_date"] <= last:
        raise RefreshError("event_outside_requested_dates")
    if (
        not row["vehicle_group_id"]
        or not row["auction_condition_id"]
        or "|" in row["vehicle_group_id"]
        or "|" in row["auction_condition_id"]
        or not isinstance(item.get("pbctStatCd"), str)
        or item["pbctStatCd"] not in RESULT_CODES
    ):
        raise RefreshError("source_event_contract")
    return row


def build_snapshot(store, previous, delta, first, last, transform):
    same_rules = previous and previous["transform_sha256"] == transform
    events = unpack(store, previous["events_sha256"]) if previous else {}
    changed = {identity for identity, item in delta.items() if events.get(identity) != item}
    cancellations = 0
    for identity in changed & events.keys():
        before, after = events[identity]["pbctStatCd"], delta[identity]["pbctStatCd"]
        if before in {"0010", "0012"} and after not in {"0010", "0012"}:
            raise RefreshError("unconfirmed_outcome_change")
        if before == "0010" and after == "0012":
            cancellations += 1
    new = sum(identity not in events for identity in changed)
    updated = len(changed) - new
    events.update(delta)
    snapshot_keys = ("events_sha256", "decisions_sha256", "clean_sha256", "aggregate")
    same_rules = same_rules and "decisions_sha256" in previous
    if not changed and same_rules:
        return (
            {field: previous[field] for field in snapshot_keys},
            new,
            updated,
            cancellations,
            True,
        )

    decisions = unpack(store, previous["decisions_sha256"]) if same_rules else {}
    for identity in changed if same_rules else events:
        row = normalize(events[identity], first, last)
        scope = domestic_scope.classify_make_model(row["make"], row["model"])
        issues = list(filter(None, row["exclusion_reasons"].split(";")))
        if not scope:
            issues.append("outside_verified_domestic_catalog")
        if issues:
            decisions[identity] = {"excluded": issues}
        else:
            row["make"], row["model"] = scope
            decisions[identity] = {"row": row}

    clean = []
    exclusions = Counter()
    reasons = Counter()
    for decision in decisions.values():
        if "row" in decision:
            clean.append(decision["row"])
        else:
            issues = decision["excluded"]
            exclusions[issues[0]] += 1
            reasons.update(issues)
    if not clean:
        if not previous:
            raise RefreshError("no_qualified_domestic_events")
        prior_clean = unpack(store, previous["clean_sha256"])
        if any(events[row["source_record_id"]]["pbctStatCd"] != "0012" for row in prior_clean):
            raise RefreshError("no_qualified_domestic_events")
    clean.sort(key=lambda row: (row["event_date"], row["source_record_id"]))
    aggregate = {
        "event_count": len(events),
        "clean_count": len(clean),
        "exclusion_counts": dict(exclusions),
        "all_exclusion_reasons": dict(reasons),
        "make_counts": dict(Counter(row["make"] for row in clean)),
    }
    return (
        {
            "events_sha256": pack(store, events),
            "decisions_sha256": pack(store, decisions),
            "clean_sha256": pack(store, clean),
            "aggregate": aggregate,
        },
        new,
        updated,
        cancellations,
        False,
    )


class Refresh:
    def __init__(self, store, business_date, guard, clock=time.time):
        self.store, self.day, self.guard, self.clock = store, business_date, guard, clock
        self.etag, self.head = store.read_head()
        self.head = self.head or {"schema_version": SCHEMA, "active": None}
        if self.head.get("schema_version") != SCHEMA:
            raise RefreshError("invalid_state")
        self.active = self.head["active"]
        self.owner = uuid.uuid4().hex
        self.skipped = "already_published"

    def write(self):
        self.guard()
        self.etag = self.store.cas(self.etag, self.head)

    def checkpoint(self):
        self.job["lease_until"] = self.clock() + LEASE_SECONDS
        self.write()

    def claim(self):
        day = self.day.isoformat()
        if self.head.get("suppress_through", "") >= day or (
            self.active and self.active["business_date"] >= day
        ):
            return False
        prior = self.head.get("job")
        if prior and prior["lease_until"] > self.clock():
            raise Conflict("working")
        if prior and prior["business_date"] > day:
            raise Conflict("newer_job_pending")
        end = self.day - timedelta(days=1)
        seed = self.head.get("history_seed")
        basis = seed or self.active
        watermark = date.fromisoformat(basis["source_through"]) if basis else end
        if seed and end < watermark:
            self.skipped = "before_history_watermark"
            return False
        start = min(watermark + timedelta(days=1), end - timedelta(days=LOOKBACK_DAYS - 1))
        parts = [day, "onbid-list", start.isoformat(), end.isoformat(), SCHEMA]
        if seed:
            parts.append(seed["manifest_sha256"])
        identity = digest(encode(parts))
        self.job = (
            prior
            if prior and prior["id"] == identity
            else {
                "id": identity,
                "business_date": day,
                "start": start.isoformat(),
                "end": end.isoformat(),
                "calls": prior["calls"] if prior and prior["business_date"] == day else 0,
                "pages": [],
                "started_at": datetime.now(data.KST).isoformat(),
            }
        )
        self.job["owner"] = self.owner
        self.head["job"] = self.job
        self.checkpoint()
        return True

    def run(self, fetch):
        if not self.claim():
            return self.skipped
        try:
            return self.collect_and_publish(fetch)
        except Exception as error:
            # CAS also fences cleanup from owners that have already been superseded.
            if "job" in self.head:
                # Inconsistent/empty pages must be re-observed on retry; preserve the spent budget.
                if isinstance(error, RefreshError) and str(error) in {
                    "changing_page_total",
                    "wrong_page_number",
                    "incomplete_pagination",
                    "empty_collection",
                    "conflicting_same_event",
                    "no_qualified_domestic_events",
                    "unconfirmed_outcome_change",
                }:
                    self.job["pages"] = []
                self.job["lease_until"] = 0
                self.write()
            raise

    def collect_and_publish(self, fetch):
        job = self.job
        seed = self.head.get("history_seed")
        basis = seed or self.active
        previous = (
            json.loads(load_blob(self.store, basis["manifest_sha256"], 1024 * 1024))
            if basis
            else None
        )
        start, end = date.fromisoformat(job["start"]), date.fromisoformat(job["end"])
        delta = {}
        raw_rows = 0
        for first, last in data.month_windows(start, end):
            number = 1
            count = 0
            expected = None
            seen_pages = set()
            while True:
                self.guard()
                name = f"{first}/{last}/{number}"
                saved = next((p for p in job["pages"] if p["name"] == name), None)
                if saved:
                    raw = load_blob(self.store, saved["sha256"], PAGE_BYTES)
                else:
                    if job["calls"] >= MAX_CALLS:
                        raise RefreshError("call_budget")
                    job["calls"] += 1
                    self.checkpoint()  # Reserve even if the provider times out or this task dies.
                    raw = fetch(first, last, number)
                payload = data.decode_export(raw)
                rows, total, size = data.parse_response(payload)
                page_no = payload["body"].get("pageNo")
                if page_no is not None and int(page_no) != number:
                    raise RefreshError("wrong_page_number")
                if not 0 < size <= 1000 or len(rows) > size:
                    raise RefreshError("incomplete_pagination")
                if expected is not None and expected != total:
                    raise RefreshError("changing_page_total")
                expected = total
                count += len(rows)
                raw_rows += len(rows)
                row_hash = digest(encode(rows))
                if row_hash in seen_pages or count > total or (count < total and len(rows) != size):
                    raise RefreshError("incomplete_pagination")
                seen_pages.add(row_hash)
                for item in rows:
                    row = normalize(item, str(first), str(last))
                    if item.get("dspsMthodCd") != "0001":
                        raise RefreshError("source_sale_contract")
                    identity = row["source_record_id"]
                    if identity in delta and delta[identity] != item:
                        raise RefreshError("conflicting_same_event")
                    delta[identity] = item
                if not saved:
                    self.job["pages"].append(
                        {
                            "name": name,
                            "sha256": blob(self.store, raw),
                            "bytes": len(raw),
                            "rows": len(rows),
                            "observed_at": datetime.now(data.KST).isoformat(),
                        }
                    )
                    self.checkpoint()
                if count == total:
                    break
                number += 1
        if not delta:
            raise RefreshError("empty_collection")
        scope_start = min(job["start"], previous["scope_start"]) if previous else job["start"]
        version = transform_version()
        snapshot, new, updated, cancelled, reused = build_snapshot(
            self.store, previous, delta, scope_start, job["end"], version
        )
        now = datetime.now(data.KST).isoformat()
        manifest = {
            **snapshot,
            "schema_version": SCHEMA,
            "job_id": job["id"],
            "business_date": job["business_date"],
            "scope_start": scope_start,
            "query_start": job["start"],
            "query_end": job["end"],
            "source": data.ENDPOINT,
            "transform_sha256": version,
            "pages": job["pages"],
            "raw_rows": raw_rows,
            "download_bytes": sum(p["bytes"] for p in job["pages"]),
            "calls_reserved": job["calls"],
            "new_events": new,
            "changed_events": updated,
            "confirmed_award_cancellations": cancelled,
            "inferred_deletions": 0,
            "reused": bool(reused),
            "started_at": job["started_at"],
            "published_at": now,
            "production_promoted": False,
            "elapsed_since_first_attempt_seconds": round(
                (
                    datetime.fromisoformat(now) - datetime.fromisoformat(job["started_at"])
                ).total_seconds(),
                3,
            ),
            "previous_manifest_sha256": self.active["manifest_sha256"] if self.active else None,
        }
        if previous and "history_input_sha256" in previous:
            manifest["history_input_sha256"] = previous["history_input_sha256"]
            manifest["history_seed_sha256"] = (
                seed["manifest_sha256"] if seed else previous["history_seed_sha256"]
            )
        checksum = blob(self.store, encode(manifest))
        self.head = {
            "schema_version": SCHEMA,
            "active": {
                "business_date": job["business_date"],
                "source_from": scope_start,
                "source_through": job["end"],
                "published_at": now,
                "clean_count": snapshot["aggregate"]["clean_count"],
                "data_version": snapshot["clean_sha256"],
                "manifest_sha256": checksum,
            },
        }
        self.write()
        return "published"


def rollback(store, expected):
    """Restore the preceding verified snapshot only when HEAD still names this release."""
    etag, head = store.read_head()
    if not head or (head.get("active") or {}).get("manifest_sha256") != expected:
        raise Conflict("pointer_changed_or_job_active")
    if head.get("history_seed") or (head.get("job") and head["job"]["lease_until"] > time.time()):
        raise Conflict("pointer_changed_or_job_active")
    current = json.loads(load_blob(store, expected, 1024 * 1024))
    previous = current["previous_manifest_sha256"]
    if previous is None:
        raise RefreshError("no_previous_publication")
    manifest = json.loads(load_blob(store, previous, 1024 * 1024))
    load_blob(store, manifest["events_sha256"], SNAPSHOT_BYTES)
    load_blob(store, manifest["clean_sha256"], SNAPSHOT_BYTES)
    if "decisions_sha256" in manifest:
        load_blob(store, manifest["decisions_sha256"], SNAPSHOT_BYTES)
    head.pop("job", None)
    head["suppress_through"] = head["active"]["business_date"]
    head["active"] = {
        "business_date": manifest["business_date"],
        "source_from": manifest["scope_start"],
        "source_through": manifest["query_end"],
        "published_at": manifest["published_at"],
        "clean_count": manifest["aggregate"]["clean_count"],
        "data_version": manifest["clean_sha256"],
        "manifest_sha256": previous,
    }
    store.cas(etag, head)
    return previous
