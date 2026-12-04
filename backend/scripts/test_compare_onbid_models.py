"""Compare identical synthetic models to exercise time/group safeguards."""

import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import Mock, patch

import numpy as np
import pandas as pd
from compare_onbid_models import compare
from onbid_model import train
from test_onbid_model import fixture_data


class FrozenComparisonTest(unittest.TestCase):
    def test_only_unseen_events_after_both_cutoffs_enter_both_scores(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            rows = fixture_data()
            rows.loc[0, "make"] = "미검토"
            rows.to_csv(root / "history.csv", index=False)
            metrics = train(root / "history.csv", root / "candidate", 3, 1, domestic_only=True)
            self.assertEqual(metrics["dataset_scope"]["included_rows"], len(rows) - 1)
            holdout = rows.iloc[1:8].copy()
            holdout["event_date"] = pd.date_range("2025-02-04", periods=len(holdout)).strftime(
                "%Y-%m-%d"
            )
            holdout.iloc[1:, holdout.columns.get_loc("vehicle_group_id")] += "-unseen"
            holdout["source_record_id"] += "-new"
            holdout["model_year"] += 1
            holdout.to_csv(root / "future.csv", index=False)
            args = (root / "candidate", root / "candidate", root / "future.csv")
            report = compare(*args, date(2025, 2, 4), date(2025, 2, 28))
            self.assertEqual((report["rows"], report["previously_observed_group_rows"]), (6, 1))
            self.assertEqual(report["models"]["baseline"], report["models"]["candidate"])
            self.assertEqual(report["models"]["candidate"]["all_before_deferral"]["rows"], 6)
            with self.assertRaises(ValueError):
                compare(*args, date(2025, 2, 3), date(2025, 2, 28))

    def test_event_and_group_inventory_exclusions_and_service_aliases(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            baseline, candidate = root / "baseline", root / "candidate"
            baseline.mkdir()
            candidate.mkdir()
            id_columns = ["source_record_id", "vehicle_group_id"]
            inventories = {
                (baseline, "split_assignments.csv"): [("old-a", "group-a"), ("both", "both-group")],
                (baseline, "excluded_boundary_groups.csv"): [("old-b", "group-b")],
                (candidate, "split_assignments.csv"): [("old-c", "group-c")],
                (candidate, "excluded_boundary_groups.csv"): [("old-d", "group-d")],
            }
            for (directory, filename), records in inventories.items():
                pd.DataFrame(records, columns=id_columns).to_csv(directory / filename, index=False)
            identifiers = [
                ("old-a", "new-group-a"),
                ("new-b", "group-b"),
                ("new-c", "group-c"),
                ("old-d", "new-group-d"),
                ("both", "both-group"),
                ("fresh-1", "alias-car"),
                ("fresh-2", "canonical-car"),
            ]
            holdout = pd.DataFrame(identifiers, columns=id_columns).assign(
                event_date="2027-01-01",
                make="현대자동차",
                model="소나타",
                model_year=2023,
                odometer_km=40000,
                fuel="가솔린",
                vehicle_category="승용차",
                price_krw=1000000,
            )
            holdout.loc[6, ["make", "model"]] = ["현대", "쏘나타"]
            path = root / "holdout.csv"
            holdout.to_csv(path, index=False)
            alias = {
                "make": "현대자동차",
                "model": "소나타",
                "fuel": "가솔린",
                "vehicle_category": "승용차",
                "odometer_km": 40000,
                "age_years": 4,
            }
            canonical = {**alias, "make": "현대", "model": "쏘나타"}
            bundles = []
            for references in (
                [alias, {**canonical, "odometer_km": 150000, "age_years": 10}],
                [canonical],
            ):
                model = Mock()
                model.predict.side_effect = lambda frame: np.full(len(frame), 1000000)
                bundles.append(
                    {
                        "model": model,
                        "reference_train": pd.DataFrame(references),
                        "metadata": {
                            "source_sha256": "fixture",
                            "created_at": "2026-01-01",
                            "selected_model": "fixture",
                            "support_ranges": {},
                            "interval": {"absolute_radius_krw": 50000},
                            "split": {"end_exclusive": "2026-12-01T00:00:00Z"},
                        },
                    }
                )
            args = (baseline, candidate, path, date(2027, 1, 1), date(2027, 1, 1))
            with patch("compare_onbid_models.load_bundle", side_effect=bundles):
                report = compare(*args)
            self.assertEqual(report["previously_observed_group_rows"], 3)
            self.assertEqual(report["previously_observed_event_rows"], 3)
            self.assertEqual(report["previously_observed_rows"], 5)
            self.assertEqual(report["rows"], 2)
            self.assertEqual(report["models"]["baseline"]["supported_rows"], 1)
            self.assertEqual(report["models"]["candidate"]["supported_rows"], 2)
            for name, bundle, spellings in zip(
                ("baseline", "candidate"),
                bundles,
                (["소나타", "쏘나타"], ["쏘나타", "쏘나타"]),
                strict=True,
            ):
                self.assertEqual(
                    bundle["model"].predict.call_args.args[0].model.tolist(), spellings
                )
                self.assertEqual(report["models"][name]["by_model"]["쏘나타"]["rows"], 2)
            for invalid in (
                holdout.drop(columns="source_record_id"),
                holdout.assign(source_record_id=" "),
            ):
                invalid.to_csv(path, index=False)
                with self.assertRaisesRegex(ValueError, "source_record_id"):
                    compare(*args)
