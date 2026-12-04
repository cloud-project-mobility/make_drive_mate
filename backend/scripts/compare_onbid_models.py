"""Evaluate two frozen trusted bundles on the same previously unused domestic award events."""

import argparse
import hashlib
import json
from collections import Counter
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd
from onbid_model import (
    FEATURES,
    domestic_training_frame,
    load_bundle,
    load_data,
    regression_metrics,
    service_support,
)


def evaluated_rows(bundle, events):
    reference, meta = bundle["reference_train"], bundle["metadata"]
    inputs, reason_counts, supported = [], Counter(), []
    for index in range(len(events)):
        x = events.iloc[[index]][FEATURES].copy()
        reasons, _, _ = service_support(x, reference, meta["support_ranges"])
        inputs.append(x)
        reason_counts.update(reasons)
        supported.append(not reasons)
    predicted = bundle["model"].predict(pd.concat(inputs))
    actual = events.price_krw.to_numpy()
    radius = meta["interval"]["absolute_radius_krw"]
    mask = np.array(supported)
    labels = events["canonical_model"].to_numpy()
    covered = np.abs(actual - predicted) <= radius

    def summarize(indices):
        if not indices.any():
            return None
        return {
            **regression_metrics(actual[indices], predicted[indices]),
            "interval_coverage_pct": float(100 * np.mean(covered[indices])),
            "mean_interval_width_krw": float(
                np.mean((predicted + radius - np.maximum(0, predicted - radius))[indices])
            ),
        }

    return {
        "data_version": meta["source_sha256"],
        "model_created_at": meta["created_at"],
        "selected_model": meta["selected_model"],
        "all_before_deferral": summarize(np.ones(len(events), dtype=bool)),
        "supported": summarize(mask),
        "coverage_pct": float(100 * mask.mean()),
        "supported_rows": int(mask.sum()),
        "deferred_rows": int((~mask).sum()),
        "reasons": dict(reason_counts),
        "by_model": {
            model: {
                "rows": len(group),
                "supported": summarize(mask & (labels == model)),
                "all": summarize(labels == model),
            }
            for model, group in events.groupby("canonical_model")
        },
    }


def compare(baseline, candidate, holdout, start, end):
    if end < start:
        raise ValueError("Invalid holdout bounds.")
    all_events = load_data(holdout, require_event_id=True)
    period = all_events[all_events.sold_at.dt.date.between(start, end)]
    domestic, scope = domestic_training_frame(period)
    # Group the report by reviewed nameplate; each fitted service receives the actual
    # input spelling.
    events = period.loc[domestic.index].assign(canonical_model=domestic["model"])
    bundles, seen_groups, seen_events = {}, set(), set()
    for name, model_dir in (("baseline", baseline), ("candidate", candidate)):
        bundle = load_bundle(model_dir / "model_bundle.joblib")
        observed_through = pd.Timestamp(bundle["metadata"]["split"]["end_exclusive"])
        if pd.Timestamp(start, tz="UTC") < observed_through:
            raise ValueError(
                "Holdout must follow both frozen models' complete development periods."
            )
        for file in ("split_assignments.csv", "excluded_boundary_groups.csv"):
            inventory = pd.read_csv(
                model_dir / file, usecols=["vehicle_group_id", "source_record_id"], dtype=str
            )
            groups = inventory.vehicle_group_id.str.strip()
            ids = inventory.source_record_id.str.strip()
            if groups.fillna("").eq("").any() or ids.fillna("").eq("").any():
                raise ValueError(
                    "Development inventory contains a missing vehicle group or event ID."
                )
            seen_groups.update(groups)
            seen_events.update(ids)
        bundles[name] = bundle
    seen_group = events.vehicle_group_id.isin(seen_groups)
    seen_event = events.source_record_id.isin(seen_events)
    repeated = seen_group | seen_event
    events = events.loc[~repeated]
    if events.empty:
        raise ValueError("No new in-scope events after event, group and time exclusions.")
    return {
        "start": start.isoformat(),
        "end": end.isoformat(),
        "price_kind": "auction_award",
        "source_sha256": hashlib.sha256(holdout.read_bytes()).hexdigest(),
        "domestic_selection": scope,
        "previously_observed_group_rows": int(seen_group.sum()),
        "previously_observed_event_rows": int(seen_event.sum()),
        "previously_observed_rows": int(repeated.sum()),
        "rows": len(events),
        "common_event_ids_sha256": hashlib.sha256(
            json.dumps(sorted(events.source_record_id)).encode()
        ).hexdigest(),
        "policy": "frozen_models_no_promotion",
        "already_reviewed": "unknown",
        "models": {name: evaluated_rows(bundle, events) for name, bundle in bundles.items()},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("baseline", "candidate", "holdout", "output"):
        parser.add_argument("--" + key, type=Path, required=True)
    for key in ("start", "end"):
        parser.add_argument("--" + key, type=date.fromisoformat, required=True)
    args = parser.parse_args()
    report = compare(args.baseline, args.candidate, args.holdout, args.start, args.end)
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(report, output, ensure_ascii=False, indent=2, allow_nan=False)


if __name__ == "__main__":
    main()
