"""Offline archive verification, staged history and subsequent daily publication."""
import io
import json
import subprocess
import sys
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from cycle_worker import daily
from replay_daily import LocalStore, sample, page
import onbid_history as history


class HistoryTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.store = LocalStore(self.root / "store")

    def export(self, label, groups):
        files = []
        for i, (first, last, rows) in enumerate(groups):
            meta = {"count": len(rows), "totalCount": len(rows), "endpoint": daily.data.ENDPOINT,
                    "params": {"cltrTypeCd": "0002", "opbdDtStart": first, "opbdDtEnd": last},
                    "collected_at": "2026-11-24T03:00:00+09:00"}
            file = self.root / f"{label}-{i}.json"
            file.write_bytes(daily.encode({"meta": meta, "items": rows}))
            files.append(file)
        run = daily.data.import_exports(files, self.root / label)
        return run / "manifest.json"

    def stage(self, path):
        return history.stage(self.store, path, daily.digest(path.read_bytes()))

    def day(self, number, rows):
        return daily.Refresh(self.store, date(2026, 11, number), lambda: None).run(lambda *_: page(rows))

    def active(self):
        return self.store.read_head()[1]["active"]

    def test_historical_import_is_not_a_fresh_check(self):
        path = self.export("old", [("20261101", "20261114", [sample("old", day="20261105")])])
        argv = [sys.executable, str(Path(__file__).with_name("cycle_worker.py")), "--bootstrap-history", str(path),
                "--manifest-sha256", daily.digest(path.read_bytes()), "--local-history-store", str(self.store.root)]
        first = subprocess.run(argv, check=True, capture_output=True, text=True)
        self.assertEqual(json.loads(first.stdout)["status"], "staged")
        self.assertEqual(self.stage(path), "already_staged")
        head = self.store.read_head()[1]
        self.assertIsNone(head["active"])
        seed = json.loads(daily.load_blob(self.store, head["history_seed"]["manifest_sha256"], 1024*1024))
        self.assertFalse(seed["upstream_collection_verified"])
        self.assertFalse(seed["production_promoted"])
        self.assertEqual(seed["raw_rows"], 1)
        self.assertEqual(self.day(10, []), "before_history_watermark")
        with self.assertRaisesRegex(daily.RefreshError, "empty_collection"):
            self.day(24, [])
        self.assertIsNone(self.active())
        fetch = Mock(return_value=page([sample("next")]))
        daily.Refresh(self.store, date(2026, 11, 24), lambda: None).run(fetch)
        self.assertEqual(fetch.call_args.args[:2], (date(2026, 11, 15), date(2026, 11, 23)))
        active = self.active()
        self.assertEqual((active["source_from"], active["source_through"], active["clean_count"]),
                         ("2026-11-01", "2026-11-23", 2))
        self.assertEqual(self.stage(path), "already_integrated")
        self.assertNotIn("history_seed", self.store.read_head()[1])
        manifest = json.loads(daily.load_blob(self.store, active["manifest_sha256"], 1024*1024))
        self.assertEqual(manifest["history_seed_sha256"], head["history_seed"]["manifest_sha256"])
        self.assertFalse(manifest["production_promoted"])

    def test_prefix_keeps_newer_overlap_and_rollback(self):
        self.day(24, [sample("recent", price=4000000, day="20261121")])
        original = self.active()
        path = self.export("history", [("20261101", "20261122", [sample("old", day="20261105"),
                                                                  sample("recent", price=1000000, day="20261121")])])
        self.assertEqual(self.stage(path), "staged")
        self.assertEqual(self.active(), original)
        self.day(25, [sample("next")])
        active = self.active()
        self.assertEqual(active["clean_count"], 3)
        clean = daily.unpack(self.store, active["data_version"])
        recent = next(r for r in clean if r["vehicle_group_id"] == "fixture-car-recent")
        self.assertEqual(recent["price_krw"], 4000000)
        daily.rollback(self.store, active["manifest_sha256"])
        self.assertEqual(self.active(), original)

    def test_invalid_or_missing_evidence_cannot_change_active_pointer(self):
        self.day(24, [sample("current")])
        initial = self.store.read_head()[0]
        path = self.export("bad", [("20261101", "20261109", [sample("a", day="20261108")]),
                                   ("20261111", "20261119", [sample("b", day="20261118")])])
        with self.assertRaisesRegex(daily.RefreshError, "gap"):
            self.stage(path)
        with self.assertRaisesRegex(daily.RefreshError, "checksum"):
            history.stage(self.store, path, "0" * 64)
        manifest = json.loads(path.read_bytes())
        raw = path.parent / manifest["pages"][0]["path"]
        raw.write_bytes(raw.read_bytes() + b" ")
        with self.assertRaisesRegex(daily.RefreshError, "checksum"):
            self.stage(path)
        raw.unlink()
        with self.assertRaises(daily.RefreshError):
            self.stage(path)
        csv = self.root / "clean.csv"
        csv.write_text("price_krw,make\n900000,현대\n")
        with self.assertRaises(daily.data.DataError):
            self.stage(csv)
        self.assertEqual(self.store.read_head()[0], initial)

    def test_real_collector_contract_requires_all_pages_and_award_filter(self):
        raw = page([sample("native", day="20261105")])
        opener = Mock()
        opener.open.return_value = io.BytesIO(raw)
        run = self.root / "native"
        with patch.object(daily.data, "load_key", return_value="fixture-placeholder"), \
                patch.object(daily.data.urllib.request, "build_opener", return_value=opener):
            daily.data.collect(date(2026, 11, 1), date(2026, 11, 8), run, self.root / "unused")
        path = run / "manifest.json"
        original = json.loads(path.read_bytes())
        for field, value in (("windows", []), ("filters", {"pbctStatCd": "0010"})):
            path.write_bytes(daily.encode({**original, field: value}))
            with self.assertRaises(daily.RefreshError):
                self.stage(path)
            self.assertIsNone(self.store.read_head()[1])
        path.write_bytes(daily.encode(original))
        self.assertEqual(self.stage(path), "staged")
        seed = self.store.read_head()[1]["history_seed"]
        manifest = json.loads(daily.load_blob(self.store, seed["manifest_sha256"], 1024*1024))
        self.assertTrue(manifest["upstream_collection_verified"])
        self.assertEqual(manifest["input_end"], "2026-11-08")

    def test_concurrent_daily_publication_wins_over_late_seed(self):
        path = self.export("old", [("20261101", "20261114", [sample("old", day="20261105")])])
        cas = self.store.cas

        def raced(etag, value):
            cas(None, {"schema_version": daily.SCHEMA, "active": None, "job": {"id": "another-worker"}})
            return cas(etag, value)

        with patch.object(self.store, "cas", side_effect=raced), self.assertRaises(daily.Conflict):
            self.stage(path)
        self.assertNotIn("history_seed", self.store.read_head()[1])

    def test_discard_only_matching_idle_seed_preserves_spent_call_budget(self):
        path = self.export("old", [("20261101", "20261114", [sample("old", day="20261105")])])
        expected = daily.digest(path.read_bytes())
        self.stage(path)
        with self.assertRaisesRegex(daily.RefreshError, "changed"):
            history.discard(self.store, "0" * 64)
        with self.assertRaisesRegex(daily.RefreshError, "empty_collection"):
            self.day(24, [])
        self.assertEqual(self.store.read_head()[1]["job"]["calls"], 1)
        claimed = daily.Refresh(self.store, date(2026, 11, 24), lambda: None)
        self.assertTrue(claimed.claim())
        with self.assertRaisesRegex(daily.RefreshError, "job_pending"):
            history.discard(self.store, expected)
        claimed.job["lease_until"] = 0
        claimed.write()
        self.assertEqual(history.discard(self.store, expected), "discarded")
        self.day(24, [sample("fresh")])
        active = self.active()
        self.assertEqual((active["source_from"], active["clean_count"]), ("2026-11-17", 1))
        manifest = json.loads(daily.load_blob(self.store, active["manifest_sha256"], 1024*1024))
        self.assertEqual(manifest["calls_reserved"], 2)


if __name__ == "__main__":
    unittest.main()
