"""Render the presentation figure from the replay JSON. Optional dependency: matplotlib."""
import argparse
import json
from pathlib import Path
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt


def render(report, target):
    rows = [report["rules"], report["ai_shadow_candidate"]]
    colors = ["#237768", "#4a5eaa"]
    labels = ["Reactive", "Forecast"]
    fig, axes = plt.subplots(1, 3, figsize=(10.4, 3.8), layout="constrained")
    fig.suptitle("DriveMate  |  Public aggregate worker replay", fontsize=16, fontweight="bold")
    for ax, title, values, fmt in (
        (axes[0], "Median queue wait (s)", [r["wait_seconds"]["p50"] for r in rows], "{:.0f}"),
        (axes[1], "95th-percentile wait (s)", [r["wait_seconds"]["p95"] for r in rows], "{:.0f}"),
        (axes[2], "Estimated subtotal (USD)", [r["estimated_known_subtotal_usd"] for r in rows], "{:.5f}"),
    ):
        bars = ax.bar(labels, values, color=colors, width=.57)
        ax.set_ylim(0, max(values) * 1.24)
        ax.bar_label(bars, labels=[fmt.format(x) for x in values], padding=4)
        ax.set_title(title, fontsize=11)
        ax.spines[["top", "right", "left"]].set_visible(False)
        ax.yaxis.set_visible(False)
        ax.tick_params(axis="x", length=0)
    period = report["evaluation_kst"]
    fig.supxlabel(f"{report['source_kind']}   ·   {rows[0]['succeeded']} jobs per policy   ·   {period} KST",
                  fontsize=9)
    fig.savefig(target, dpi=180)
    plt.close(fig)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    render(json.loads(args.report.read_text()), args.output)
