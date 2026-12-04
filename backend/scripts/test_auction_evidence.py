"""Synthetic offline contracts only. Fixtures are never added to the collected corpus."""

import csv
import json
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import Mock

from assistant_worker import parse_request, respond
from auction_evidence import build, fact_cards, retrieve
from onbid_worker import WorkerError


def analysis():
    return {
        "vehicle": {
            "make": "현대",
            "model": "그랜저",
            "model_year": 2023,
            "age_years": 3,
            "fuel": "하이브리드",
            "odometer_km": 120000,
        },
        "months": [0, 6, 12],
        "monthly_km": 1000,
        "monthly_upkeep_krw": 300000,
    }


class AuctionEvidenceTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.csv = self.root / "synthetic.csv"
        base = {
            "price_kind": "auction_award",
            "is_synthetic": "False",
            "make": "현대자동차",
            "model": "그랜저 하이브리드",
            "fuel": "휘발유+전기",
            "model_year": 2023,
            "odometer_km": 120000,
            "event_date": "2026-11-20",
            "price_krw": 12000000,
        }
        rows = [
            {
                **base,
                "source_record_id": f"event-{i}",
                "vehicle_group_id": f"car-{i}",
                "price_krw": (i + 1) * 1000000,
            }
            for i in range(3)
        ]
        rows += [
            {
                **base,
                "source_record_id": "repeat",
                "vehicle_group_id": "car-0",
                "event_date": "2026-11-19",
            },
            {**base, "source_record_id": "petrol", "vehicle_group_id": "petrol", "fuel": "휘발유"},
            {**base, "source_record_id": "old", "vehicle_group_id": "old", "model_year": 2018},
            {
                **base,
                "source_record_id": "stale",
                "vehicle_group_id": "stale",
                "event_date": "2023-01-01",
            },
        ]
        with self.csv.open("w", encoding="utf-8", newline="") as stream:
            writer = csv.DictWriter(stream, fieldnames=rows[0].keys())
            writer.writeheader()
            writer.writerows(rows)
        self.db = self.root / "awards.sqlite3"
        self.manifest = build([self.csv, self.csv], self.db)

    def test_actual_values_exact_filters_dedup_and_no_future_estimates(self):
        self.assertEqual(self.manifest["records"], 7)
        self.assertEqual(self.manifest["duplicate_events"], 7)
        found = retrieve(
            self.db, analysis(), self.manifest["database_sha256"], today=date(2026, 12, 3)
        )
        self.assertEqual(found["matched_count"], 3)
        self.assertEqual(found["summary"]["median_krw"], 2000000)
        self.assertEqual(
            found["monthly"], [{"month": "2026-11", "count": 3, "median_krw": 2000000}]
        )
        self.assertEqual(found["costs"][-1]["assumed_upkeep_krw"], 3600000)
        self.assertTrue(all(len(row["source_ref"]) == 24 for row in found["cases"]))
        self.assertNotIn("prediction_krw", json.dumps(found))
        self.assertTrue(
            any(row["id"] == "auction_scope" and row["required"] for row in fact_cards(found))
        )
        with self.assertRaises(ValueError):
            retrieve(self.db, analysis(), "0" * 64)
        with self.assertRaises(ValueError):
            build([self.csv], self.db)

    def test_missing_fuel_and_unmatched_inputs_never_expand_to_other_cars(self):
        for fuel in (None, "unknown", ""):
            query = analysis()
            query["vehicle"]["fuel"] = fuel
            found = retrieve(self.db, query, today=date(2026, 12, 3))
            self.assertEqual(found["status"], "needs_vehicle_details")
            self.assertEqual(found["cases"], [])
        query = analysis()
        query["vehicle"]["model"] = "' OR 1=1 --"
        self.assertEqual(retrieve(self.db, query, today=date(2026, 12, 3))["status"], "no_match")

    def test_assistant_uses_retrieved_cards_without_model_and_keeps_scope(self):
        request = {
            "question": "차량 분석해줘",
            "context": {"demo": False, "vehicle": None, "maintenance": [], "next_plan": None},
            "auction_analysis": analysis(),
        }
        parsed = parse_request(json.dumps(request).encode())
        found = retrieve(self.db, analysis(), today=date(2026, 12, 3))
        selector = Mock(
            return_value=json.dumps(
                {
                    "status": "answered",
                    "answer": "검색된 사례의 차량 조건을 비교해 보세요.",
                    "fact_ids": ["auction_distribution"],
                }
            )
        )
        result = respond(parsed, selector, auction=found)
        self.assertIsNone(result["valuation"])
        self.assertEqual(result["auction_evidence"], found)
        self.assertIn("auction_scope", [fact["id"] for fact in result["facts"]])
        self.assertNotIn("analysis_missing", selector.call_args.args[0])
        with self.assertRaises(WorkerError):
            parse_request(json.dumps({**request, "analysis": analysis()}).encode())


if __name__ == "__main__":
    unittest.main()
