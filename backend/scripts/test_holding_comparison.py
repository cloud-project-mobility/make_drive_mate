"""The prices in these tests are fabricated to exercise decision boundaries."""

import copy
import json
import unittest

from domestic_scope import classify_make_model
from holding_comparison import compare_holding
from onbid_worker import WorkerError, parse_request


def scenario(month, value, low, upkeep):
    return {
        "status": "conditional_scenario",
        "months": month,
        "prediction_krw": value,
        "interval_low_krw": low,
        "assumed_upkeep_krw": upkeep,
        "assumed_combined_cost_krw": 100 - value + upkeep,
    }


class OwnershipTest(unittest.TestCase):
    def test_exact_aliases_and_foreign_or_ambiguous_models(self):
        for make, model, expected in [
            ("현대자동차(주)", "소나타", ("현대", "쏘나타")),
            ("기아자동차", "ｋ５", ("기아", "K5")),
            ("르노삼성", "SM6", ("르노코리아", "SM6")),
            ("쉐보레", "스파크", ("한국GM", "스파크")),
            ("쌍용자동차", "티볼리", ("KG모빌리티", "티볼리")),
            ("쉐보레", "카마로", None),
            ("수입", "K5", None),
            (None, "K5", None),
            ("기아", "K5 임의트림", None),
        ]:
            self.assertEqual(classify_make_model(make, model), expected)

    def test_only_eligible_horizons_are_ranked_and_downside_is_conditional(self):
        rows = [scenario(0, 100, 70, 0), scenario(6, 90, 65, 10), scenario(12, 85, 61, 30)]
        evidence = {"status": "supported_exploratory", "prediction_krw": 100, "scenarios": rows}
        criteria = {"minimum_hold_months": 6, "target_sale_krw": 80, "holding_budget_krw": 30}
        result = compare_holding(evidence, criteria)
        self.assertEqual((result["months"], result["status"]), (6, "conditional"))
        self.assertFalse(rows[0]["holding"]["minimum_hold_met"])
        self.assertFalse(rows[2]["holding"]["holding_budget_met"])
        self.assertEqual(
            compare_holding(evidence, {"minimum_hold_months": 24})["status"], "no_match"
        )
        now = compare_holding(evidence, {"holding_budget_krw": 0})
        self.assertEqual((now["months"], now["status"]), (0, "eligible"))

    def test_deferred_and_non_monotonic_prices_are_never_replaced(self):
        evidence = {
            "status": "supported_exploratory",
            "prediction_krw": 100,
            "scenarios": [scenario(6, 111, 80, 20), {"status": "deferred", "months": 12}],
        }
        original = copy.deepcopy(evidence)
        result = compare_holding(evidence, {"target_sale_krw": 0})
        self.assertIsNone(result["months"])
        self.assertEqual(
            evidence["scenarios"][0]["prediction_krw"], original["scenarios"][0]["prediction_krw"]
        )
        self.assertEqual(evidence["scenarios"][0]["holding"]["status"], "non_monotonic")
        self.assertNotIn("prediction_krw", evidence["scenarios"][1])

    def test_invalid_criteria_never_reach_the_model(self):
        request = {"vehicle": {"model": "K5", "age_years": 3, "odometer_km": 20000}}
        for criteria in (
            None,
            {"minimum_hold_months": 0.5},
            {"target_sale_krw": True},
            {"holding_budget_krw": -1},
            {"minimum_hold_months": 25},
            {"target_sale_krw": 1_000_000_001},
            {"secret": 1},
        ):
            with self.assertRaises(WorkerError):
                parse_request(json.dumps({**request, "holding_criteria": criteria}).encode())


if __name__ == "__main__":
    unittest.main()
