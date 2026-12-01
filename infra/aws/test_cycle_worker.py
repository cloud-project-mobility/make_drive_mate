"""Daily collector, S3 fencing and SQS acknowledgment with no network requests."""
import io
import json
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import Mock, patch

from cycle_worker import AwsAdapter, daily, process_message, validate_message
from replay_daily import LocalStore, page, sample


class DailyTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = LocalStore(Path(temp.name))
        self.store.delete = Mock()
        self.day = date(2026, 11, 24)
        self.msg = {"Body": '{"kind":"refresh","schema_version":2,"scheduled_at":"2026-11-23T18:00:00Z"}',
                    "ReceiptHandle": "test-receipt"}
        self.rows = [sample("a"), sample("b")]

    def run_job(self, day, rows):
        return daily.Refresh(self.store, day, lambda: None).run(lambda *_: page(rows))

    def manifest(self):
        active = self.store.read_head()[1]["active"]
        return json.loads(daily.load_blob(self.store, active["manifest_sha256"], 1024 * 1024))

    def test_duplicate_business_date_across_message_ids(self):
        fetch = Mock(return_value=page(self.rows))
        self.assertEqual(process_message(self.msg, self.store, fetch)["status"], "published")
        other = {**self.msg, "MessageId": "retry", "ReceiptHandle": "other-receipt"}
        self.assertEqual(process_message(other, self.store, fetch)["status"], "already_published")
        self.assertEqual(self.store.delete.call_count, 2)
        self.assertEqual(fetch.call_count, 1)

    def test_message_contract_and_legacy_send_timestamp(self):
        self.assertEqual(validate_message(self.msg), self.day)
        with self.assertRaises(ValueError):
            validate_message({**self.msg, "Body": '{"kind":"refresh","schema_version":true}'})
        with self.assertRaises(ValueError):
            validate_message({**self.msg, "Body": '{"kind":"refresh","kind":"refresh"}'})
        self.assertEqual(validate_message({**self.msg, "Body": '{"kind":"refresh","schema_version":1}',
                                          "Attributes": {"SentTimestamp": "1795456800000"}}), self.day)

    def test_incremental_correction_absence_cancellation_and_rule_change(self):
        self.run_job(self.day, self.rows)
        self.run_job(date(2026, 11, 25), [sample("a", 5500000)])
        changed = self.manifest()
        self.assertEqual((changed["changed_events"], changed["aggregate"]["clean_count"]), (1, 2))
        self.run_job(date(2026, 11, 26), [sample("a", status="0012")])
        cancelled = self.manifest()
        self.assertEqual(cancelled["aggregate"]["exclusion_counts"], {"not_awarded": 1})
        self.assertEqual(cancelled["aggregate"]["event_count"], 2)
        self.run_job(date(2026, 11, 27), [sample("a", status="0012")])
        unchanged = self.manifest()
        self.assertTrue(unchanged["reused"])
        self.assertEqual(cancelled["clean_sha256"], unchanged["clean_sha256"])
        with patch.object(daily, "transform_version", return_value="0" * 64):
            self.run_job(date(2026, 11, 28), [sample("a", status="0012")])
        self.assertFalse(self.manifest()["reused"])

    def test_empty_partial_and_conflicting_source_keep_last_good(self):
        self.run_job(self.day, self.rows)
        prior = self.store.read_head()[1]["active"]
        for response in (page([]), page([], total=3), page([sample("a"), sample("a", 6000000)]),
                         b'{"header":{"resultCode":"unexpected"}}'):
            with self.assertRaises((daily.RefreshError, daily.data.DataError)):
                daily.Refresh(self.store, date(2026, 11, 25), lambda: None).run(lambda *_: response)
            self.assertEqual(self.store.read_head()[1]["active"], prior)
        self.run_job(date(2026, 11, 25), self.rows)
        self.assertTrue(self.manifest()["reused"])

    def test_only_explicit_cancellation_can_remove_final_award(self):
        self.run_job(self.day, [sample("a")])
        before = self.store.read_head()[1]["active"]
        for status in ("0002", "0011", "9999"):
            with self.subTest(status=status), self.assertRaises(daily.RefreshError):
                self.run_job(date(2026, 11, 25), [sample("a", status=status), sample("b")])
            self.assertEqual(self.store.read_head()[1]["active"], before)
        self.run_job(date(2026, 11, 25), [sample("a", status="0012"), sample("b", status="0002")])
        cancelled = self.manifest()
        self.assertEqual(cancelled["aggregate"]["clean_count"], 0)
        self.assertEqual(daily.unpack(self.store, cancelled["clean_sha256"]), [])
        self.assertEqual(self.store.read_head()[1]["active"]["clean_count"], 0)
        self.run_job(date(2026, 11, 26), [sample("a", status="0012")])
        self.assertTrue(self.manifest()["reused"])
        self.run_job(date(2026, 11, 27), [sample("b")])
        self.assertEqual(self.manifest()["aggregate"]["clean_count"], 1)

    def test_never_seed_day_with_only_nonaward_or_incomplete_data(self):
        for item in (sample("a", status="0002"), sample("a", status="0012"), sample("a", price=0)):
            with self.assertRaisesRegex(daily.RefreshError, "no_qualified_domestic_events"):
                self.run_job(self.day, [item])
            self.assertIsNone(self.store.read_head()[1]["active"])

    def test_spot_crash_resumes_page_on_new_worker_with_spent_budget(self):
        first = page(self.rows[:1], total=2, size=1)
        last = page(self.rows[1:], number=2, total=2, size=1)
        with self.assertRaises(OSError):
            process_message(self.msg, self.store, Mock(side_effect=[first, OSError()]))
        self.store.delete.assert_not_called()
        retry = Mock(return_value=last)
        process_message(self.msg, self.store, retry)
        retry.assert_called_once()
        self.assertEqual(retry.call_args.args[-1], 2)
        self.assertEqual(self.manifest()["calls_reserved"], 3)
        self.assertEqual(self.manifest()["pages"][0]["sha256"], daily.digest(first))

    def test_stale_owner_cannot_publish_or_release_newer_lease(self):
        first = daily.Refresh(self.store, self.day, lambda: None, clock=lambda: 10)
        self.assertTrue(first.claim())
        with self.assertRaises(daily.Conflict):
            daily.Refresh(self.store, self.day, lambda: None, clock=lambda: 11).claim()
        second = daily.Refresh(self.store, self.day, lambda: None, clock=lambda: 350)
        self.assertTrue(second.claim())
        with self.assertRaises(daily.Conflict):
            first.checkpoint()
        self.assertEqual(self.store.read_head()[1]["job"]["owner"], second.owner)

    def test_failed_archive_and_failed_ack_resume_without_recollection(self):
        original = self.store.create

        def fail(key, raw):
            if b'"transform_sha256"' in raw:
                raise OSError("upload interrupted")
            return original(key, raw)

        with patch.object(self.store, "create", side_effect=fail), self.assertRaises(OSError):
            process_message(self.msg, self.store, lambda *_: page(self.rows))
        self.assertIsNone(self.store.read_head()[1]["active"])
        self.store.delete.assert_not_called()
        fetch = Mock(side_effect=AssertionError("unexpected source call"))
        self.store.delete.side_effect = OSError("ack lost")
        with self.assertRaises(OSError):
            process_message(self.msg, self.store, fetch)
        self.store.delete.side_effect = None
        self.assertEqual(process_message(self.msg, self.store, fetch)["status"], "already_published")
        fetch.assert_not_called()

    def test_rollback_fenced_and_redelivery_cannot_undo_it(self):
        self.run_job(self.day, self.rows)
        previous = self.store.read_head()[1]["active"]
        self.run_job(date(2026, 11, 25), [sample("a", 4200000)])
        latest = self.store.read_head()[1]["active"]
        with self.assertRaises(daily.Conflict):
            daily.rollback(self.store, previous["manifest_sha256"])
        daily.rollback(self.store, latest["manifest_sha256"])
        self.assertEqual(self.store.read_head()[1]["active"], previous)
        self.assertEqual(self.run_job(date(2026, 11, 25), []), "already_published")

    def test_retry_budget_persists_across_workers(self):
        with patch.object(daily, "MAX_CALLS", 1):
            with self.assertRaises(TimeoutError):
                process_message(self.msg, self.store, Mock(side_effect=TimeoutError()))
            fetch = Mock()
            with self.assertRaisesRegex(daily.RefreshError, "call_budget"):
                process_message(self.msg, self.store, fetch)
            fetch.assert_not_called()
            self.store.delete.assert_not_called()

    def test_s3_absence_and_conditional_requests(self):
        adapter = AwsAdapter.__new__(AwsAdapter)
        adapter.s3, adapter.settings, adapter.encryption = Mock(), Mock(bucket="private"), {}
        adapter.s3.list_objects_v2.return_value = {"Contents": [{"Key": daily.HEAD + ".other"}]}
        self.assertEqual(adapter.read_head(), (None, None))
        adapter.s3.get_object.assert_not_called()
        adapter.s3.list_objects_v2.return_value = {"Contents": [{"Key": daily.HEAD}]}
        stream = io.BytesIO(b'{"active":null}')
        adapter.s3.get_object.return_value = {"ETag": '"old"', "Body": stream}
        self.assertEqual(adapter.read_head(), ('"old"', {"active": None}))
        self.assertTrue(stream.closed)
        adapter.conditional_put = Mock(return_value='"next"')
        self.assertEqual(adapter.cas('"old"', {}), '"next"')
        adapter.conditional_put.assert_called_with(daily.HEAD, b"{}", {"IfMatch": '"old"'})
        adapter.cas(None, {})
        adapter.conditional_put.assert_called_with(daily.HEAD, b"{}", {"IfNoneMatch": "*"})
