#!/usr/bin/env python3
"""Render the experiment comparison from saved planner counts and timing summaries."""

import argparse
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D

DEFAULT = Path(__file__).resolve().parents[1] / "experiments/connected-prefix"
LABELS = {"join3": "Region chain", "q8_default": "TPC-H Q8", "fact_dimensions": "Fact + dimensions"}
SERIES = {"baseline": ("Original SQLite", "#1d6082"), "modified": ("Modified SQLite", "#a54924")}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--experiment", type=Path, default=DEFAULT)
    args = parser.parse_args()
    root = args.experiment
    search = json.loads((root / "results/search.json").read_text())["queries"]
    timing = json.loads((root / "results/timing.json").read_text())["queries"]
    queries = [q for q in LABELS if q in search and q in timing]
    if not queries:
        parser.error("No paired trace and timing evidence")

    fig, axes = plt.subplots(1, 3, figsize=(12.5, 3.7), sharey=True)
    configuration = [
        ("Preparation time", "µs per statement", "prepare_ns", 1e3, False),
        ("Cost evaluations", "Planner extensions · log scale", None, 1, True),
        ("Execution time", "ms per statement · log scale", "execute_ns", 1e6, True),
    ]
    for ax, (title, xlabel, phase, scale, logarithmic) in zip(axes, configuration):
        for i, query in enumerate(queries):
            row = len(queries) - i - 1
            for offset, (config, (_, color)) in zip((0.13, -0.13), SERIES.items()):
                if phase:
                    m = timing[query]["configurations"][config][phase]
                    errors = [[(m["median"] - m["q1"]) / scale], [(m["q3"] - m["median"]) / scale]]
                    ax.errorbar(m["median"] / scale, row + offset, xerr=errors, fmt="o",
                                color=color, capsize=3, markersize=6, zorder=3)
                else:
                    ax.scatter(search[query][config]["counts"]["costed"], row + offset,
                               color=color, s=37, zorder=3)
        if logarithmic:
            ax.set_xscale("log")
        ax.set_title(title, loc="left", fontsize=12, fontweight="bold", pad=12)
        ax.set_xlabel(xlabel, loc="left", color="#394853")
        ax.set_yticks(range(len(queries)), [LABELS[q] for q in reversed(queries)])
        ax.set_ylim(-0.55, len(queries) - 0.45)
        ax.grid(True, axis="x", color="#dce5ed", linewidth=0.7)
        ax.tick_params(axis="y", length=0)
        ax.spines[["top", "right", "left"]].set_visible(False)
        ax.spines["bottom"].set_color("#99adba")
    fig.legend([Line2D([], [], marker="o", color=color, linestyle="none", markersize=7)
                for _, color in SERIES.values()], [label for label, _ in SERIES.values()],
               loc="upper right", bbox_to_anchor=(0.98, 0.99), ncol=2, frameon=False)
    fig.text(0.115, 0.045, "Timing dots show medians. Whiskers span the 25th to 75th percentiles.",
             color="#394853", fontsize=9)
    fig.subplots_adjust(left=0.14, right=0.98, bottom=0.25, top=0.78, wspace=0.3)
    output = root / "plots/comparison.png"
    output.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(output, dpi=180, facecolor="white")


if __name__ == "__main__":
    main()
