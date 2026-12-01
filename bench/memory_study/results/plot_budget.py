"""Render aggregate held-out retrieval measurements at three discrete budgets."""
import argparse
import gzip
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.ticker import PercentFormatter


# Open markers and a smaller cross keep exact ties legible on the handoff panel.
METHODS = [
    ("forgekit", "ForgeKit lexical", "#0072B2", "o", "-", 6.5),
    ("bm25", "BM25 turns", "#D55E00", "D", "--", 6.2),
    ("minilm-rrf", "Turn BM25 + MiniLM", "#008066", "s", "-", 8.5),
    ("rolling-summary", "Rolling summary", "#904B83", "^", "-.", 6.8),
    ("sliding-window", "Sliding window", "#4B5058", "x", ":", 5.8),
]
PANELS = [
    ("locomo", "LoCoMo", "dialogues"),
    ("engineering", "Engineering incidents", "incident families"),
    ("handoffs", "Handoffs", "workspaces"),
]
BUDGETS = [256, 512, 1024]


def main(summary_path, output_path):
    with gzip.open(summary_path, "rt", encoding="utf-8") as source:
        groups = json.load(source)["groups"]
    rows = {(g["corpus"], g["method"], g["budget"]): g for g in groups if g["split"] == "test"}

    plt.rcParams.update({
        "font.family": "DejaVu Sans", "font.size": 10,
        "axes.edgecolor": "#b4bbc3", "axes.labelcolor": "#29323b",
        "xtick.color": "#47525d", "ytick.color": "#47525d",
        "figure.facecolor": "white", "axes.facecolor": "white",
    })
    fig, axes = plt.subplots(1, 3, figsize=(12.4, 5.75), sharey=True)
    fig.subplots_adjust(left=0.075, right=0.985, top=0.655, bottom=0.247, wspace=0.15)
    fig.text(0.075, 0.943, "Memory retrieval under a fixed output budget",
             fontsize=19, weight="bold", color="#18232e", va="center")
    fig.text(0.075, 0.885, "Complete annotated evidence on answerable questions, "
             "with equal weight per test cluster", fontsize=11, color="#42515c")
    for ax, (corpus, panel_title, unit) in zip(axes, PANELS):
        first = rows[corpus, "forgekit", BUDGETS[0]]
        n = first["complete"]["n"]
        ax.text(0.0, 1.16, panel_title, transform=ax.transAxes, fontsize=13,
                weight="bold", color="#18232e")
        ax.text(0.0, 1.065, f"{first['answerable']} questions · {n} {unit}",
                transform=ax.transAxes, fontsize=9.2, color="#52616d")
        for method, label, color, marker, style, size in METHODS:
            values = [rows[corpus, method, budget]["complete"]["estimate"] for budget in BUDGETS]
            ax.plot(range(3), values, color=color, marker=marker, linestyle=style,
                    linewidth=1.8, markersize=size, markerfacecolor="white",
                    markeredgewidth=1.6, label=label)
        ax.set_xlim(-0.17, 2.17)
        ax.set_xticks(range(3), ["256", "512", "1,024"])
        ax.set_ylim(-0.04, 1.06)
        ax.set_yticks([0, 0.25, 0.50, 0.75, 1.00])
        ax.yaxis.set_major_formatter(PercentFormatter(1, decimals=0))
        ax.set_axisbelow(True)
        ax.grid(axis="y", color="#e0e5e8", linewidth=0.8)
        ax.spines[["top", "left", "right"]].set_visible(False)
        ax.tick_params(axis="both", length=0, pad=6)
    handles, labels = axes[0].get_legend_handles_labels()
    fig.legend(handles, labels, ncols=len(METHODS), loc="center left",
               bbox_to_anchor=(0.068, 0.823), frameon=False, handlelength=2.2,
               columnspacing=1.9, fontsize=9.8)
    fig.text(0.525, 0.154, "Maximum returned tokens (GPT-2 BPE)", ha="center",
             color="#29323b", fontsize=10.5)
    fig.text(0.075, 0.063, "Lines connect the three observed token ceilings. Intermediate "
             "budgets were not tested. Actual token use can fall below each ceiling.",
             fontsize=9.2, color="#42515c")
    fig.savefig(output_path, dpi=180, format="png", metadata={"Software": "Matplotlib"})
    plt.close(fig)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--summary", type=Path, required=True, help="Saved summary.json.gz")
    parser.add_argument("--out", type=Path, required=True, help="Output PNG path")
    args = parser.parse_args()
    main(args.summary, args.out)
