"""Reproducible temporal refresh. Keep source data and bundles outside version control."""
import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone, date
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend/scripts"))
import onbid_model as model
from compare_onbid_models import compare

BASELINE_SHA = "9b9ddccbac7a206577b0c61cea3d8e6cff09d83a6808b5288474bacec4894e1a"
BOUNDARIES = ["2026-08-01", "2026-09-01", "2026-10-01"]
HOLDOUT_START = "2026-11-04"
HOLDOUT_END = "2026-12-02"


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def write(path, value):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    with Path(path).open("x", encoding="utf-8") as handle:
        json.dump(value, handle, indent=2, ensure_ascii=False, allow_nan=False, default=str)


def prepare(args):
    if sha(args.baseline / "model_bundle.joblib") != BASELINE_SHA:
        raise ValueError("The exact deployed baseline artifact is required.")
    historical = model.load_data(args.historic, require_event_id=True)
    refresh = model.load_data(args.refresh, require_event_id=True)
    recent = model.load_data(args.recent, require_event_id=True)
    if max(historical.sold_at.max(), refresh.sold_at.max()) >= pd.Timestamp(HOLDOUT_START, tz="UTC"):
        raise ValueError("Fresh holdout leaked into development input.")
    # Prefer newly observed official records for the same event. Preserve and count corrections.
    duplicate = refresh.source_record_id.isin(historical.source_record_id)
    common = refresh.loc[duplicate].set_index("source_record_id")
    old = historical.set_index("source_record_id").loc[common.index]
    fields = ["vehicle_group_id", "sold_at", "price_krw", *model.FEATURES]
    changes = {key: int((common[key].fillna("<NA>").astype(str) !=
                        old[key].fillna("<NA>").astype(str)).sum()) for key in fields}
    merged = pd.concat([historical, refresh], ignore_index=True).drop_duplicates("source_record_id", keep="last")
    # Normalized CSV still contains event_date. Ensure aliases cannot override canonical fields on reload.
    aliases = {"event_date", "model_generation", "category", "displacement_cc", "mileage_km"}
    merged = merged.drop(columns=[key for key in aliases if key in merged])
    merged = merged.sort_values(["sold_at", "source_record_id"])
    args.output.mkdir(parents=True, exist_ok=True)
    combined = args.output / "development.csv"
    if combined.exists():
        raise ValueError("Refusing to overwrite a prepared run.")
    merged.to_csv(combined, index=False)
    domestic, scope = model.domestic_training_frame(model.load_data(combined, require_event_id=True))
    splits, dropped, info = model.chronological_group_split(domestic, boundaries=BOUNDARIES)
    recent_domestic, recent_scope = model.domestic_training_frame(recent)
    plan = {
        "frozen_at_utc": datetime.now(timezone.utc).isoformat(),
        "purpose": "Refresh training recency while holding algorithm candidates, scope and support guards fixed",
        "baseline_sha256": BASELINE_SHA,
        "inputs": {key: {"path": str(getattr(args, key).resolve()), "sha256": sha(getattr(args, key))}
                   for key in ("historic", "refresh", "recent")},
        "development_sha256": sha(combined),
        "historical_rows": len(historical), "refresh_rows": len(refresh),
        "duplicate_event_rows": int(duplicate.sum()), "new_historical_event_rows": int((~duplicate).sum()),
        "refreshed_field_changes": changes, "merged_rows": len(merged),
        "development_scope": scope, "split": info,
        "fresh_holdout": {"start": HOLDOUT_START, "end": HOLDOUT_END, "scope": recent_scope,
                          "exclude": "all groups and event IDs in either model's entire development inventory"},
        "selection": "Minimum August validation MAE among fixed median, group median, ExtraTrees and RandomForest",
        "n_estimators": 200, "random_state": 42,
        "calibration": "September residual order statistic, nominal 80%",
        "internal_test": "October 1 to November 3; no model selection on this split",
        "promotion": "No automated promotion; new November/December holdout is small",
        "inference_scope_changes": False,
    }
    write(args.output / "plan.json", plan)
    print(json.dumps({key: plan[key] for key in ("historical_rows", "refresh_rows", "new_historical_event_rows",
                                               "duplicate_event_rows", "merged_rows", "development_scope", "split")},
                     ensure_ascii=False, indent=2), flush=True)


def training(args):
    plan = json.loads((args.output / "plan.json").read_text(encoding="utf-8"))
    if sha(args.output / "development.csv") != plan["development_sha256"]:
        raise ValueError("Prepared input changed after plan freeze.")
    metadata = model.train(args.output / "development.csv", args.output / "candidate",
                           n_estimators=plan["n_estimators"], n_jobs=4, domestic_only=True,
                           split_boundaries=plan["split"]["boundaries"])
    print(json.dumps({key: metadata[key] for key in ("selected_model", "validation_scores", "test_metrics",
                                                   "service_support_audit")}, ensure_ascii=False, indent=2), flush=True)


def evaluation(args):
    plan = json.loads((args.output / "plan.json").read_text(encoding="utf-8"))
    if sha(args.recent) != plan["inputs"]["recent"]["sha256"]:
        raise ValueError("Holdout input changed after plan freeze.")
    if sha(args.baseline / "model_bundle.joblib") != plan["baseline_sha256"]:
        raise ValueError("Baseline changed after plan freeze.")
    result = compare(args.baseline, args.output / "candidate", args.recent,
                     date.fromisoformat(HOLDOUT_START), date.fromisoformat(HOLDOUT_END))
    result["already_reviewed"] = False
    result["candidate_sha256"] = sha(args.output / "candidate/model_bundle.joblib")
    write(args.output / "comparison.json", result)
    print(json.dumps({"rows": result["rows"], "excluded": result["previously_observed_rows"],
                      "models": {name: {key: value[key] for key in ("all_before_deferral", "supported",
                                "supported_rows", "deferred_rows", "reasons")} for name, value in result["models"].items()}},
                     ensure_ascii=False, indent=2), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=["prepare", "train", "evaluate"])
    for key in ("baseline", "historic", "refresh", "recent", "output"):
        parser.add_argument("--" + key, type=Path, required=True)
    args = parser.parse_args()
    {"prepare": prepare, "train": training, "evaluate": evaluation}[args.phase](args)


if __name__ == "__main__":
    main()
