"""Verify a pinned original Onbid collection and stage it for the next daily check."""

import re
from collections import Counter
from datetime import date, datetime, timedelta
from pathlib import Path

import onbid_daily as daily
import onbid_data as data

MAX_PAGES = 512
MAX_ROWS = 100_000
MAX_INPUT = 256 * 1024 * 1024
MAX_RAW = 96 * 1024 * 1024
MAX_MANIFEST = 1024 * 1024


def require(condition, reason):
    if not condition:
        raise daily.RefreshError("history_" + reason)


def pinned_file(path, checksum, limit):
    require(
        isinstance(checksum, str) and re.fullmatch(r"[0-9a-f]{64}", checksum), "invalid_checksum"
    )
    require(path.is_file(), "missing_file")
    with path.open("rb") as source:
        raw = source.read(limit + 1)
    require(len(raw) <= limit and daily.digest(raw) == checksum, "size_or_checksum")
    return raw


def source_date(value):
    parsed = date.fromisoformat(value)
    require(value == parsed.isoformat(), "invalid_date")
    return parsed


def window(first, last, today):
    start, end = source_date(first), source_date(last)
    require(start <= end < today and (end - start).days <= 3660, "date_range")
    return start, end


def inspect_collection(store, path, expected_sha, now):
    original = pinned_file(path, expected_sha, MAX_MANIFEST)
    m = data.decode_export(original)
    data.reject_credentials(m)
    require(
        m.get("complete") is True
        and m.get("source") == "onbid"
        and m.get("endpoint") == data.ENDPOINT
        and m.get("catalog_url") == data.CATALOG
        and m.get("schema_version") == data.SCHEMA_VERSION,
        "source_manifest",
    )
    kind = m.get("source_format", "onbid-api-v1")
    imported = kind == data.EXPORT_FORMAT
    if imported:
        require(
            m.get("complete_scope") == "local_import"
            and m.get("upstream_collection_verified") is False
            and m.get("price_kind") == "mixed_auction_results",
            "source_contract",
        )
    else:
        require(
            kind == "onbid-api-v1"
            and m.get("price_kind") == "auction_award"
            and m.get("filters")
            == {
                "cltrTypeCd": "0002",
                "prptDivCd": data.PROPERTY_CODES,
                "dspsMthodCd": "0001",
                "pbctStatCd": "0010",
            },
            "source_contract",
        )
    today = now.astimezone(data.KST).date()
    start, end = window(m["date_start"], m["date_end"], today)
    pages = m.get("pages")
    require(
        isinstance(pages, list)
        and 0 < len(pages) <= MAX_PAGES
        and type(m.get("row_count")) is int
        and 0 < m["row_count"] <= MAX_ROWS,
        "limits",
    )

    root = path.parent.resolve()
    delta, totals, sources = {}, {}, []
    fetched, numbers = Counter(), Counter()
    seen_files, seen_hashes = set(), set()
    seen_batches = set()
    total_bytes = total_rows = 0
    for p in pages:
        relative = Path(p["path"])
        require(
            len(relative.parts) == 2
            and relative.parts[0] == "raw"
            and relative.suffix == ".json"
            and relative not in seen_files
            and p["sha256"] not in seen_hashes,
            "raw_path_or_repeat",
        )
        raw_path = root / relative
        require(raw_path.resolve() == raw_path and raw_path.is_file(), "raw_path")
        raw = pinned_file(raw_path, p["sha256"], min(MAX_INPUT - total_bytes, MAX_RAW))
        total_bytes += len(raw)
        seen_files.add(relative)
        seen_hashes.add(p["sha256"])
        payload = data.decode_export(raw)
        first, last = window(p["date_start"], p["date_end"], today)
        require(start <= first <= last <= end and p.get("source_format", kind) == kind, "window")
        timestamp = datetime.fromisoformat(p["observed_at"])
        require(
            timestamp.utcoffset() is not None
            and timestamp <= now
            and timestamp.astimezone(data.KST).date() > last,
            "observation_time",
        )
        pair = first, last
        if imported:
            rows, metadata = data.parse_export(payload)
            require(
                all(p.get(k) == v for k, v in metadata.items()) and pair not in totals,
                "export_metadata",
            )
            require(
                metadata["query_parameters"].get("cltrTypeCd", "0002") == "0002",
                "export_vehicle_scope",
            )
            total = len(rows)
        else:
            data.reject_credentials(payload)
            rows, total, size = data.parse_response(payload)
            number = numbers[pair] + 1
            batch = pair, daily.digest(daily.encode(rows))
            require(batch not in seen_batches, "duplicate_api_page")
            seen_batches.add(batch)
            require(
                type(p.get("page")) is int
                and p["page"] == number
                and int(payload["body"].get("pageNo", number)) == number
                and 0 < size <= 1000
                and p.get("reported_page_size") == size
                and p.get("total_count") == total
                and (pair not in totals or totals[pair] == total)
                and len(rows) == min(size, total - fetched[pair])
                and (number == 1 or fetched[pair] < total),
                "api_pagination",
            )
        numbers[pair] += 1
        fetched[pair] += len(rows)
        totals[pair] = total
        total_rows += len(rows)
        require(
            total_rows <= m["row_count"]
            and type(p.get("returned_rows")) is int
            and p["returned_rows"] == len(rows),
            "row_count",
        )
        for item in rows:
            if not imported:
                require(
                    item.get("pbctStatCd") == "0010" and item.get("dspsMthodCd") == "0001",
                    "api_filters",
                )
            row = daily.normalize(item, first.isoformat(), last.isoformat())
            identity = row["source_record_id"]
            require(identity not in delta or delta[identity] == item, "conflicting_event")
            delta[identity] = item
        sources.append(
            {
                "sha256": daily.blob(store, raw),
                "bytes": len(raw),
                "rows": len(rows),
                "first": first.isoformat(),
                "last": last.isoformat(),
                "observed_at": p["observed_at"],
            }
        )

    require(
        total_rows == m["row_count"] and all(fetched[k] == n for k, n in totals.items()),
        "collection_count",
    )
    periods = sorted(totals)
    require(
        periods[0][0] == start
        and periods[-1][1] == end
        and all(
            a[1] + timedelta(days=1) == b[0] for a, b in zip(periods, periods[1:], strict=False)
        ),
        "coverage_gap_or_overlap",
    )
    if not imported:
        require(
            periods == list(data.month_windows(start, end))
            and m.get("windows")
            == [
                {
                    "date_start": first_day.isoformat(),
                    "date_end": last_day.isoformat(),
                    "total_count": totals[first_day, last_day],
                    "fetched_rows": fetched[first_day, last_day],
                }
                for first_day, last_day in periods
            ],
            "api_windows",
        )
    daily.blob(store, original)
    provenance = {
        "history_input_sha256": expected_sha,
        "source_format": kind,
        "source": data.ENDPOINT,
        "upstream_collection_verified": not imported,
        "input_start": start.isoformat(),
        "input_end": end.isoformat(),
        "raw_rows": total_rows,
        "source_pages": sources,
    }
    return delta, provenance


def stage(store, manifest_path, expected_sha, now=None):
    """Store immutable artifacts then CAS the seed. Only the next live check publishes."""
    now = now or datetime.now(data.KST)
    require(
        isinstance(expected_sha, str) and re.fullmatch("[0-9a-f]{64}", expected_sha),
        "invalid_checksum",
    )
    etag, head = store.read_head()
    head = head or {"schema_version": daily.SCHEMA, "active": None}
    require(head.get("schema_version") == daily.SCHEMA, "state")
    pending = head.get("history_seed")
    if pending:
        require(pending["history_input_sha256"] == expected_sha, "different_seed_pending")
        return "already_staged"
    active = head["active"]
    previous = (
        data.decode_export(daily.load_blob(store, active["manifest_sha256"], MAX_MANIFEST))
        if active
        else None
    )
    if previous and previous.get("history_input_sha256") == expected_sha:
        return "already_integrated"
    require(not head.get("job"), "daily_job_pending")
    delta, provenance = inspect_collection(store, manifest_path, expected_sha, now)
    first, last = provenance["input_start"], provenance["input_end"]
    if active:
        require(
            first < active["source_from"]
            and source_date(last) + timedelta(days=1) >= source_date(active["source_from"])
            and last <= active["source_through"],
            "history_must_extend_contiguous_prefix",
        )
        # A current daily observation has precedence over an older archived version.
        known = daily.unpack(store, previous["events_sha256"])
        delta = {k: item for k, item in delta.items() if k not in known}
        last = active["source_through"]
    transform = daily.transform_version()
    snapshot, _, _, _, _ = daily.build_snapshot(store, previous, delta, first, last, transform)
    seed = {
        **snapshot,
        **provenance,
        "schema_version": daily.SCHEMA,
        "scope_start": first,
        "query_end": last,
        "transform_sha256": transform,
        "staged_at": now.isoformat(),
        "production_promoted": False,
        "base_manifest_sha256": active["manifest_sha256"] if active else None,
    }
    checksum = daily.blob(store, daily.encode(seed))
    store.cas(
        etag,
        {
            **head,
            "history_seed": {
                "history_input_sha256": expected_sha,
                "manifest_sha256": checksum,
                "source_through": last,
            },
        },
    )
    return "staged"


def discard(store, expected_sha, now=None):
    """Drop only a matching unconsumed seed; keep daily state and reserved call counts."""
    now = now or datetime.now(data.KST)
    etag, head = store.read_head()
    seed = (head or {}).get("history_seed")
    require(seed and seed["history_input_sha256"] == expected_sha, "pending_seed_changed")
    job = head.get("job")
    require(not job or job["lease_until"] <= now.timestamp(), "daily_job_pending")
    del head["history_seed"]
    store.cas(etag, head)
    return "discarded"
