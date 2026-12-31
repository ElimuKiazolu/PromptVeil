"""Figures for the paper from score.py's results (P13).

    .venv/Scripts/python -X utf8 figures.py [--results ../results/benchmark]

- f1-by-region-exact / -overlap: F1 per region on the evaluation split
  (every type), one bar per tool, 95% bootstrap intervals;
- coverage-heatmap: overlap recall per type and tool; types a tool's
  default configuration has no recogniser for are hatched and marked
  "not detected".

PNG (300 dpi) and SVG. The numbers behind each figure are in the CSV
tables next to it.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.colors import LinearSegmentedColormap  # noqa: E402

HERE = Path(__file__).resolve().parent
TOOLS = ("promptveil", "presidio", "llmguard")
# Categorical slots 1-3 (validated together on a white surface).
SERIES = {"promptveil": "#257de0", "presidio": "#f47230", "llmguard": "#00b894"}
TEXT = "#191919"
TEXT_2 = "#666666"
GRID = "#e6e6e6"
SEQUENTIAL = ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#2370cd", "#1757ac", "#0e3d7e"]
UNSUPPORTED = "#efefef"
REGION_NAMES = {"AFRICA": "Africa", "SEA": "SE Asia"}


def style() -> None:
    plt.rcParams.update({
        "font.family": "DejaVu Sans",
        "font.size": 9,
        "text.color": TEXT,
        "axes.labelcolor": TEXT_2,
        "axes.edgecolor": GRID,
        "xtick.color": TEXT_2,
        "ytick.color": TEXT_2,
        "axes.spines.top": False,
        "axes.spines.right": False,
        "svg.fonttype": "none",
    })


def save(fig, out: Path, name: str) -> None:
    fig.savefig(out / f"{name}.png", dpi=300, bbox_inches="tight", facecolor="white")
    fig.savefig(out / f"{name}.svg", bbox_inches="tight", facecolor="white")
    plt.close(fig)


def by_region(results: dict, mode: str, out: Path) -> None:
    tools = results["sets"]["eval"]["tools"]
    regions = [name.split(":", 1)[1] for name in tools["promptveil"]["groups"] if name.startswith("region:")]
    fig, ax = plt.subplots(figsize=(8.0, 3.0))
    width = 0.26
    for k, tool in enumerate(TOOLS):
        if tool not in tools:
            continue
        values, low, high = [], [], []
        for region in regions:
            entry = tools[tool]["groups"][f"region:{region}"][mode]
            f1 = entry["f1"] or 0.0
            ci = entry["f1_ci"] or [f1, f1]
            values.append(f1)
            low.append(f1 - ci[0])
            high.append(ci[1] - f1)
        xs = [i + (k - 1) * (width + 0.02) for i in range(len(regions))]
        ax.bar(xs, values, width=width, color=SERIES[tool], label=results["tools"][tool], zorder=2)
        ax.errorbar(xs, values, yerr=[low, high], fmt="none", ecolor=TEXT_2, elinewidth=0.8, capsize=1.5, zorder=3)
    ax.set_xticks(range(len(regions)), [REGION_NAMES.get(r, r) for r in regions])
    ax.set_ylim(0, 100)
    ax.set_ylabel(f"F1 ({'exact span' if mode == 'exact' else 'overlap'}), %")
    ax.yaxis.grid(True, color=GRID, linewidth=0.6, zorder=0)
    ax.tick_params(axis="x", length=0)
    ax.legend(loc="lower center", bbox_to_anchor=(0.5, 1.0), ncol=3, frameon=False)
    save(fig, out, f"f1-by-region-{mode}")


def coverage(results: dict, out: Path) -> None:
    def has_gold(cls: str) -> bool:
        set_name = "crypto" if cls == "CRYPTO" else "eval"
        return any(t["byClass"].get(cls, {}).get("gold", 0) > 0 for t in results["sets"][set_name]["tools"].values())

    # Types with no test value at all (e.g. passports) are left out.
    classes = [cls for cls in results["classes"] if has_gold(cls)]
    fig, ax = plt.subplots(figsize=(4.2, 4.6))
    cmap = LinearSegmentedColormap.from_list("recall", SEQUENTIAL)
    for j, tool in enumerate(TOOLS):
        supported = set(results["coverage"].get(tool, {}).get("classes", []))
        for i, cls in enumerate(classes):
            set_name = "crypto" if cls == "CRYPTO" else "eval"
            t = results["sets"][set_name]["tools"].get(tool)
            entry = None if t is None else t["byClass"].get(cls)
            recall = None if entry is None else entry["overlap"]["r"]
            x, y = j, len(classes) - 1 - i
            if cls not in supported:
                ax.add_patch(plt.Rectangle((x - 0.48, y - 0.46), 0.96, 0.92, facecolor=UNSUPPORTED, edgecolor="#c8c8c8", hatch="///", linewidth=0))
                ax.text(x, y, "not detected", ha="center", va="center", fontsize=7, color=TEXT_2)
                continue
            if recall is None:
                ax.add_patch(plt.Rectangle((x - 0.48, y - 0.46), 0.96, 0.92, facecolor="white", edgecolor=GRID))
                ax.text(x, y, "no data", ha="center", va="center", fontsize=7, color=TEXT_2)
                continue
            color = cmap(recall / 100)
            ax.add_patch(plt.Rectangle((x - 0.48, y - 0.46), 0.96, 0.92, facecolor=color, linewidth=0))
            ink = "white" if recall >= 55 else TEXT
            ax.text(x, y, f"{recall:.0f}", ha="center", va="center", fontsize=8, color=ink)
    ax.set_xlim(-0.5, len(TOOLS) - 0.5)
    ax.set_ylim(-0.5, len(classes) - 0.5)
    ax.set_xticks(range(len(TOOLS)), [results["tools"][t] for t in TOOLS])
    ax.xaxis.tick_top()
    ax.set_yticks(range(len(classes)), [results["classes"][c] for c in reversed(classes)])
    ax.tick_params(length=0)
    for side in ("left", "bottom", "top", "right"):
        ax.spines[side].set_visible(False)
    ax.set_title("Overlap recall per type, % (crypto: supplement set)", fontsize=8, color=TEXT_2, pad=22)
    save(fig, out, "coverage-heatmap")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--results", type=Path, default=HERE.parent / "results" / "benchmark")
    args = parser.parse_args(argv)
    results = json.loads((args.results / "results.json").read_text(encoding="utf-8"))
    style()
    for mode in ("exact", "overlap"):
        by_region(results, mode, args.results)
    coverage(results, args.results)
    print(f"figures in {args.results}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
