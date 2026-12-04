"""Retrieve actual auction awards and calculate chart data, without a price model or LLM."""

import argparse
import csv
import hashlib
import json
import re
import sqlite3
import statistics
import sys
from collections import Counter, defaultdict
from contextlib import closing
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from domestic_scope import MAKE_LOOKUP, classify_make_model, key

VERSION = "auction-evidence-v1"
SOURCE = "https://www.data.go.kr/data/15157252/openapi.do"
# Explicit reviewed spellings only. Preserve the original label in each case.
GRANDEUR = {
    key(name)
    for name in (
        "그랜저",
        "그랜져",
        "그랜저(GRANDEUR)",
        "그랜져(GRANDEUR)",
        "그랜저 하이브리드",
        "그랜저하이브리드",
        "그랜져 하이브리드",
        "그랜저(GRANDEUR) 하이브리드",
    )
}


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def identity(make, name):
    maker = key(make).removeprefix("(주)").removesuffix("(주)")
    brand = MAKE_LOOKUP.get(maker, key(make))
    reviewed = classify_make_model(make, name)
    if brand == "현대" and key(name) in GRANDEUR:
        return brand, "그랜저"
    return reviewed or (brand, key(name))


def fuel_key(value):
    value = key(value)
    if not value or value in {"unknown", "미상"}:
        return None
    if "하이브리드" in value or (
        "전기" in value and any(x in value for x in ("휘발", "가솔린", "경유"))
    ):
        return "hybrid"
    if value in {"휘발유", "휘발류", "휘방유", "휘발유(무연)", "무연휘발유", "가솔린", "gasoline"}:
        return "gasoline"
    if value in {"경유", "디젤", "diesel"}:
        return "diesel"
    if value in {"lpg", "엘피지", "엘피지(lpg)", "lpg차량", "가스"}:
        return "lpg"
    if value in {"전기", "전기차", "electric", "ev"}:
        return "electric"
    return value


def build(inputs, output):
    output = Path(output)
    if output.exists():
        raise ValueError("Choose a new database version, never overwrite a live database.")
    rows, counts = {}, Counter()
    for path in inputs:
        with Path(path).open(encoding="utf-8-sig", newline="") as handle:
            for item in csv.DictReader(handle):
                counts["input_rows"] += 1
                if item.get("price_kind") != "auction_award" or item.get(
                    "is_synthetic", "false"
                ).lower() not in {"false", "0", ""}:
                    raise ValueError("Only normalized actual award records are accepted.")
                event = item.get("source_record_id", "").strip()
                group = item.get("vehicle_group_id", "").strip()
                if not event or not group:
                    raise ValueError("Missing source event identity.")
                sold = date.fromisoformat(item["event_date"])
                year = int(float(item["model_year"]))
                mileage = float(item["odometer_km"])
                price = int(float(item["price_krw"]))
                if (
                    sold >= datetime.now(ZoneInfo("Asia/Seoul")).date()
                    or not 1900 <= year <= sold.year + 1
                    or not 0 < mileage <= 1_000_000
                    or price <= 0
                ):
                    raise ValueError("Invalid normalized auction record.")
                make, name, fuel = (
                    item.get(field) or "unknown" for field in ("make", "model", "fuel")
                )
                if any(
                    len(value) > 100 or any(ord(c) < 32 for c in value)
                    for value in (make, name, fuel)
                ):
                    counts["unsafe_attribute_rows"] += 1
                    continue
                brand, family = identity(make, name)
                normalized_fuel = fuel_key(fuel)
                conflict = "하이브리드" in key(name) and normalized_fuel not in {None, "hybrid"}
                value = (
                    hashlib.sha256(event.encode()).hexdigest()[:24],
                    hashlib.sha256(group.encode()).hexdigest(),
                    sold.isoformat(),
                    make,
                    name,
                    brand,
                    family,
                    year,
                    mileage,
                    fuel,
                    normalized_fuel,
                    price,
                    int(conflict),
                )
                counts["duplicate_events"] += int(event in rows)
                if event in rows and rows[event] != value:
                    counts["updated_events"] += 1
                rows[event] = value
    if not rows:
        raise ValueError("No valid auction awards.")
    output.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(output)) as db:
        db.execute(
            "CREATE TABLE awards (source_ref TEXT PRIMARY KEY, group_ref TEXT, "
            "event_date TEXT, make TEXT, model TEXT, brand TEXT, family TEXT, "
            "model_year INTEGER, odometer_km REAL, fuel TEXT, fuel_key TEXT, "
            "auction_award_krw INTEGER, fuel_conflict INTEGER)"
        )
        db.executemany("INSERT INTO awards VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", rows.values())
        db.execute(
            "CREATE INDEX search_awards ON awards(brand, family, event_date, model_year, fuel_key)"
        )
        manifest = {
            "schema_version": VERSION,
            "records": len(rows),
            **counts,
            "source_files": [{"sha256": digest(path), "name": Path(path).name} for path in inputs],
            "source_from": min(row[2] for row in rows.values()),
            "data_as_of": max(row[2] for row in rows.values()),
            "fuel_conflict_rows": sum(row[-1] for row in rows.values()),
        }
        db.execute("CREATE TABLE metadata (document TEXT NOT NULL)")
        db.execute("INSERT INTO metadata VALUES (?)", (json.dumps(manifest, ensure_ascii=False),))
        db.commit()
    manifest["database_sha256"] = digest(output)
    output.with_suffix(".manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return manifest


def retrieve(path, analysis, expected_sha=None, *, today=None):
    today = today or datetime.now(ZoneInfo("Asia/Seoul")).date()
    path = Path(path or "")
    if not path.is_file():
        raise ValueError("Auction database is unavailable.")
    checksum = digest(path)
    if expected_sha and (
        not re.fullmatch(r"[a-f0-9]{64}", expected_sha) or checksum != expected_sha
    ):
        raise ValueError("Auction database checksum mismatch.")
    vehicle = analysis["vehicle"]
    year = vehicle.get("model_year")
    if type(year) is not int or not 1970 <= year <= today.year:
        raise ValueError("A confirmed model year is required.")
    make, name = vehicle.get("make") or "", vehicle["model"]
    if key(make) == "unknown":
        make = ""
    brand, family = identity(make, name)
    fuel = fuel_key(vehicle.get("fuel"))
    mileage = float(vehicle["odometer_km"])
    spread = max(30_000, mileage * 0.4)
    # Recent history is explicit; old collected awards remain available in the archive.
    first = (today - timedelta(days=365 * 3)).isoformat()
    params = [
        brand,
        family,
        first,
        today.isoformat(),
        year - 2,
        year + 2,
        max(0, mileage - spread),
        mileage + spread,
    ]
    filters = {
        "make": make,
        "model": name,
        "model_year": year,
        "fuel": vehicle.get("fuel"),
        "year_min": year - 2,
        "year_max": year + 2,
        "mileage_min": params[-2],
        "mileage_max": params[-1],
        "from_date": first,
        "through_date": (today - timedelta(days=1)).isoformat(),
    }
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        meta = json.loads(db.execute("SELECT document FROM metadata").fetchone()[0])
        if meta.get("schema_version") != VERSION:
            raise ValueError("Unsupported auction database.")
        broad = db.execute(
            "SELECT COUNT(*) FROM awards WHERE brand=? AND family=?", (brand, family)
        ).fetchone()[0]
        # Unknown fuel never silently expands to petrol. Missing input asks for confirmation.
        matches = []
        if make and fuel:
            params.append(fuel)
            matches = db.execute(
                """SELECT * FROM (
                SELECT *, ROW_NUMBER() OVER(PARTITION BY group_ref
                    ORDER BY event_date DESC, source_ref DESC) AS recency
                FROM awards WHERE brand=? AND family=? AND event_date>=? AND event_date<?
                AND model_year BETWEEN ? AND ? AND odometer_km BETWEEN ? AND ?
                AND fuel_key=? AND fuel_conflict=0) WHERE recency=1
                ORDER BY event_date DESC, source_ref""",
                params,
            ).fetchall()
    fields = (
        "source_ref",
        "event_date",
        "make",
        "model",
        "model_year",
        "odometer_km",
        "fuel",
        "auction_award_krw",
    )
    cases = [{field: row[field] for field in fields} for row in matches[:60]]
    prices = [row["auction_award_krw"] for row in matches]
    months = defaultdict(list)
    for row in matches:
        months[row["event_date"][:7]].append(row["auction_award_krw"])
    summary = (
        {
            "count": len(prices),
            "median_krw": round(statistics.median(prices)),
            "min_krw": min(prices),
            "max_krw": max(prices),
        }
        if len(prices) >= 3
        else None
    )
    status = (
        "needs_vehicle_details" if not make or not fuel else "matched" if matches else "no_match"
    )
    warnings = [
        "온비드 공매 낙찰 사례이며 소비자 시세·내 차 예상 매도가·미래 가격이 아닙니다.",
        "사고·수리·침수·트림·옵션과 세대가 같은 차량인지 확인되지 않았습니다.",
        "연식 ±2년, 동일 연료, 표시된 주행거리 범위와 최근 3년으로 검색했습니다.",
    ]
    if len(matches) < 10:
        warnings.append(
            "조건에 맞는 사례가 적습니다. 표본 부족을 다른 연료나 연식의 가격으로 "
            "채우지 않았습니다."
        )
    if len(matches) > 60:
        warnings.append(
            "그래프는 최근 60건을 표시하며 집계는 검색 조건에 맞는 전체 사례를 사용합니다."
        )
    if meta["data_as_of"] < (today - timedelta(days=7)).isoformat():
        warnings.append(
            "자료의 마지막 낙찰일이 일주일 이상 지났습니다. 최신 거래가 포함되지 "
            "않았을 수 있습니다."
        )
    return {
        "schema_version": VERSION,
        "status": status,
        "method": "structured-filter-retrieval",
        "price_kind": "auction_award",
        "data_version": checksum,
        "data_as_of": meta["data_as_of"],
        "source_from": meta["source_from"],
        "total_records": meta["records"],
        "source_url": SOURCE,
        "filters": filters,
        "same_model_archive_count": broad,
        "matched_count": len(matches),
        "displayed_count": len(cases),
        "cases": cases,
        "summary": summary,
        "monthly": [
            {"month": month, "count": len(values), "median_krw": round(statistics.median(values))}
            for month, values in sorted(months.items())
            if len(values) >= 3
        ],
        "costs": [
            {
                "months": month,
                "assumed_upkeep_krw": round(analysis.get("monthly_upkeep_krw", 0) * month),
                "odometer_km": mileage + analysis.get("monthly_km", 0) * month,
            }
            for month in analysis.get("months", [0, 6, 12])
        ],
        "warnings": warnings,
    }


def fact_cards(result):
    cards = [
        {
            "id": "auction_scope",
            "kind": "caution",
            "required": True,
            "statement": " ".join(result["warnings"]),
        },
        {
            "id": "auction_count",
            "kind": "evidence",
            "statement": (
                f"자료 마지막 낙찰일 {result['data_as_of']}. 동일 모델군·연료, 연식 "
                f"±2년과 주행거리 조건에 맞는 실제 낙찰 {result['matched_count']}건."
            ),
        },
    ]
    if result["summary"]:
        summary = result["summary"]
        cards.append(
            {
                "id": "auction_distribution",
                "kind": "evidence",
                "statement": (
                    f"검색된 실제 낙찰 사례의 중앙값 {summary['median_krw'] / 10000:,.1f}"
                    f"만원, 관측 범위 {summary['min_krw'] / 10000:,.1f}"
                    f"~{summary['max_krw'] / 10000:,.1f}만원. 내 차 추정가격이나 예측 "
                    "구간이 아닙니다."
                ),
            }
        )
    for row in result["cases"][:4]:
        cards.append(
            {
                "id": "auction_case:" + row["source_ref"],
                "kind": "evidence",
                "statement": (
                    f"{row['event_date']} {row['model']} {row['model_year']}년식 "
                    f"{row['fuel']} {row['odometer_km']:,.0f}km 낙찰 "
                    f"{row['auction_award_krw'] / 10000:,.1f}만원."
                ),
            }
        )
    for row in result["costs"]:
        cards.append(
            {
                "id": "entered_cost_" + str(row["months"]),
                "kind": "evidence",
                "statement": (
                    f"사용자 입력 가정으로 {row['months']}개월 누적 유지비 "
                    f"{row['assumed_upkeep_krw'] / 10000:,.1f}만원. 예상 누적 주행거리 "
                    f"{row['odometer_km']:,.0f}km. 감가·미래 매도가를 포함하지 않은 단순 "
                    "계산입니다."
                ),
            }
        )
    return cards


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    builder = commands.add_parser("build")
    builder.add_argument("--input", type=Path, nargs="+", required=True)
    builder.add_argument("--output", type=Path, required=True)
    query = commands.add_parser("query")
    query.add_argument("--database", required=True)
    query.add_argument("--sha256")
    args = parser.parse_args()
    try:
        if args.command == "build":
            result = build(args.input, args.output)
        else:
            from onbid_worker import MAX_REQUEST_BYTES, parse_request

            result = {
                "ok": True,
                "evidence": retrieve(
                    args.database,
                    parse_request(sys.stdin.buffer.read(MAX_REQUEST_BYTES + 1)),
                    args.sha256,
                ),
            }
        print(json.dumps(result, ensure_ascii=False, allow_nan=False))
        return 0
    except Exception:
        print(json.dumps({"ok": False, "error": {"code": "AUCTION_EVIDENCE_UNAVAILABLE"}}))
        return 3


if __name__ == "__main__":
    raise SystemExit(main())
