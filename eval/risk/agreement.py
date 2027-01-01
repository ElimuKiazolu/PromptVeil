"""Risk-meter agreement (P13): the extension's risk meter against human
labels on the 100 agreement prompts.

Inputs
- eval/risk/labels.csv: the raters' sheet (written once by
  extension/scripts/eval-risk.ts); columns rater_a and rater_b hold Low,
  Medium or High (case ignored). rater_b may be left empty: the figures
  between raters are then left out.
- eval/results/risk/meter.csv: the meter's level per prompt.

Figures, each with a 95% bootstrap interval (1,000 resamples of prompts,
seeded):
- meter vs each rater, and vs the prompts both raters gave the same label:
  exact agreement, Cohen's kappa, linearly weighted kappa (the levels are
  ordered), and the confusion matrix;
- rater A vs rater B: the same figures (how far people agree with each
  other, the ceiling for the meter);
- agreement by number of details in the prompt (prompts.jsonl strata).

Writes eval/results/risk/agreement.md and agreement.json.

Usage: python agreement.py [--labels labels.csv] [--meter ../results/risk/meter.csv]
"""

from __future__ import annotations

import argparse
import csv
import json
import random
from pathlib import Path

HERE = Path(__file__).resolve().parent
RESULTS = HERE.parent / "results" / "risk"
LEVELS = ["low", "medium", "high"]
RESAMPLES = 1000
SEED = 1302


def read_levels(path: Path, column: str) -> dict[str, str]:
    out: dict[str, str] = {}
    with path.open(encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            value = (row.get(column) or "").strip().lower()
            if value == "":
                continue
            if value not in LEVELS:
                raise ValueError(f"{path.name} {row['id']}: {column} is {value!r}, not Low/Medium/High")
            out[row["id"]] = value
    return out


def kappa(pairs: list[tuple[str, str]], weighted: bool) -> float:
    """Cohen's kappa; weighted: linear weights on the ordered levels."""
    n = len(pairs)
    if n == 0:
        return float("nan")
    k = len(LEVELS)
    index = {level: i for i, level in enumerate(LEVELS)}
    observed = [[0.0] * k for _ in range(k)]
    for a, b in pairs:
        observed[index[a]][index[b]] += 1 / n
    rows = [sum(observed[i]) for i in range(k)]
    cols = [sum(observed[i][j] for i in range(k)) for j in range(k)]

    def weight(i: int, j: int) -> float:
        if weighted:
            return abs(i - j) / (k - 1)
        return 0.0 if i == j else 1.0

    disagree_obs = sum(weight(i, j) * observed[i][j] for i in range(k) for j in range(k))
    disagree_exp = sum(weight(i, j) * rows[i] * cols[j] for i in range(k) for j in range(k))
    if disagree_exp == 0:
        return float("nan")
    return 1 - disagree_obs / disagree_exp


def exact(pairs: list[tuple[str, str]]) -> float:
    return sum(a == b for a, b in pairs) / len(pairs) if pairs else float("nan")


def confusion(pairs: list[tuple[str, str]]) -> list[list[int]]:
    index = {level: i for i, level in enumerate(LEVELS)}
    table = [[0] * len(LEVELS) for _ in LEVELS]
    for a, b in pairs:
        table[index[a]][index[b]] += 1
    return table


def interval(pairs: list[tuple[str, str]], statistic, rng: random.Random) -> tuple[float, float]:
    values = []
    for _ in range(RESAMPLES):
        sample = [pairs[rng.randrange(len(pairs))] for _ in pairs]
        value = statistic(sample)
        if value == value:
            values.append(value)
    if not values:
        return (float("nan"), float("nan"))
    values.sort()
    return (values[int(0.025 * len(values))], values[min(len(values) - 1, int(0.975 * len(values)))])


def compare(name: str, first: dict[str, str], second: dict[str, str], rng: random.Random) -> dict[str, object]:
    ids = sorted(set(first) & set(second))
    pairs = [(first[i], second[i]) for i in ids]
    result: dict[str, object] = {"comparison": name, "prompts": len(pairs)}
    for label, statistic in (
        ("exact", exact),
        ("kappa", lambda p: kappa(p, False)),
        ("weightedKappa", lambda p: kappa(p, True)),
    ):
        low, high = interval(pairs, statistic, rng) if pairs else (float("nan"), float("nan"))
        result[label] = {"value": statistic(pairs) if pairs else float("nan"), "low": low, "high": high}
    result["confusion"] = confusion(pairs)
    return result


def fmt(metric: dict[str, float]) -> str:
    value = metric["value"]
    if value != value:
        return "n/a"
    return f"{value:.2f} ({metric['low']:.2f}–{metric['high']:.2f})"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--labels", default=str(HERE / "labels.csv"))
    parser.add_argument("--meter", default=str(RESULTS / "meter.csv"))
    parser.add_argument("--prompts", default=str(HERE / "prompts.jsonl"))
    args = parser.parse_args()
    labels = Path(args.labels)
    meter = read_levels(Path(args.meter), "level")
    rater_a = read_levels(labels, "rater_a")
    rater_b = read_levels(labels, "rater_b")
    if not rater_a:
        raise SystemExit("labels.csv has no rater_a labels yet")
    rng = random.Random(SEED)
    comparisons = [compare("meter vs rater A", meter, rater_a, rng)]
    if rater_b:
        comparisons.append(compare("meter vs rater B", meter, rater_b, rng))
        agreed = {i: rater_a[i] for i in rater_a if rater_b.get(i) == rater_a[i]}
        comparisons.append(compare("meter vs both raters (where they agree)", meter, agreed, rng))
        comparisons.append(compare("rater A vs rater B", rater_a, rater_b, rng))

    details = {}
    with Path(args.prompts).open(encoding="utf-8") as handle:
        for line in handle:
            record = json.loads(line)
            details[record["id"]] = len(record["details"])
    strata = []
    for low, high, label in ((0, 0, "0"), (1, 1, "1"), (2, 2, "2"), (3, 3, "3"), (4, 5, "4–5")):
        ids = [i for i in rater_a if low <= details.get(i, -1) <= high and i in meter]
        pairs = [(meter[i], rater_a[i]) for i in ids]
        strata.append({"details": label, "prompts": len(pairs), "exact": exact(pairs)})

    RESULTS.mkdir(parents=True, exist_ok=True)
    (RESULTS / "agreement.json").write_text(
        json.dumps({"comparisons": comparisons, "byDetails": strata}, indent=2) + "\n", encoding="utf-8", newline="\n"
    )
    lines = [
        "# Risk meter vs human labels",
        "",
        "Levels Low / Medium / High. 95% bootstrap intervals (1,000 resamples of prompts).",
        "",
        "| Comparison | Prompts | Exact agreement | Cohen's kappa | Weighted kappa (linear) |",
        "|---|---|---|---|---|",
    ]
    for c in comparisons:
        lines.append(
            f"| {c['comparison']} | {c['prompts']} | {fmt(c['exact'])} | {fmt(c['kappa'])} | {fmt(c['weightedKappa'])} |"
        )
    for c in comparisons:
        lines += ["", f"**{c['comparison']}** (rows: first, columns: second)", "", "| | Low | Medium | High |", "|---|---|---|---|"]
        for level, row in zip(LEVELS, c["confusion"]):
            lines.append(f"| {level.capitalize()} | " + " | ".join(str(v) for v in row) + " |")
    lines += ["", "**Meter vs rater A by number of details in the prompt**", "", "| Details | Prompts | Exact agreement |", "|---|---|---|"]
    for s in strata:
        value = s["exact"]
        lines.append(f"| {s['details']} | {s['prompts']} | {'n/a' if value != value else f'{value:.2f}'} |")
    (RESULTS / "agreement.md").write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print("\n".join(lines[:6 + len(comparisons)]))


if __name__ == "__main__":
    main()
