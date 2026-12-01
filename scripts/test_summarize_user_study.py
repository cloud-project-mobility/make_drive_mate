import csv
import io
from pathlib import Path
import unittest

from summarize_user_study import FIELDS, QUESTIONS, TASKS, report


def fixture(pid="P001", **changes):
    row = dict.fromkeys(FIELDS, "")
    row.update(id=pid, role="external", consent="yes", mode="connected", evidence_helpful="5", task_ease="4")
    row.update({key: "yes" for key in QUESTIONS})
    for task in TASKS:
        row.update({f"{task}_status": "success", f"{task}_seconds": "12", f"{task}_errors": "0"})
    return {**row, **changes}


def summarize(*rows):
    stream = io.StringIO()
    writer = csv.DictWriter(stream, fieldnames=FIELDS)
    writer.writeheader()
    writer.writerows(rows)
    stream.seek(0)
    return report(stream)


class StudyTest(unittest.TestCase):
    def test_empty_actual_template(self):
        with (Path(__file__).resolve().parents[1]/"docs/user-study/responses-template.csv").open() as stream:
            self.assertIn("외부 참여자 0명", report(stream))

    def test_roles_modes_and_skipped_denominators(self):
        result = summarize(fixture(comment="private fixture text"), fixture("P002", role="team"),
                           fixture("P003", register_status="assisted", mode="example"),
                           fixture("P004", evidence_status="skipped", evidence_seconds="", evidence_errors="",
                                   future_condition="skipped", evidence_helpful="skipped"))
        self.assertIn("외부 참여자 3명", result)
        self.assertIn("실제 서버 환경 · 2명", result)
        self.assertIn("합성 예시 환경 · 1명", result)
        self.assertIn("| 근거·주의 확인 | 1/1 | 0 | 0 | 1 |", result)
        self.assertIn("| 미래 비교가 가정임을 이해 | 1/1 | 1 |", result)
        self.assertNotIn("private fixture text", result)

    def test_reject_duplicates_missing_and_out_of_range(self):
        for rows in ((fixture(),fixture()), (fixture(compare_status=""),), (fixture(defer_seconds="-1"),),
                     (fixture(evidence_helpful="6"),), (fixture(consent="no"),)):
            with self.subTest(), self.assertRaises(ValueError):
                summarize(*rows)
