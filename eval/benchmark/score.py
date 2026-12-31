"""Scores the benchmark (P13): PromptVeil, Presidio and LLM Guard on the
same inputs.

    .venv/Scripts/python -X utf8 score.py [--inputs out/inputs] [--kaggle out/kaggle/predictions]
        [--local out/predictions] [--out ../results/benchmark]

Each tool's types are mapped to the benchmark's classes (MAPS below; a
type with no class is left out and listed in results.json). Per prompt:

- exact: a gold value counts when a prediction of its class has the same
  start and end; a prediction is correct when it equals a gold value;
- overlap: a gold value counts when a prediction of its class overlaps
  it; a prediction is correct when it overlaps a gold value of its class.

Precision = correct predictions / predictions, recall = gold values found
/ gold values, F1 their harmonic mean, micro-averaged over prompts and
classes. Well-known public figures and organisations (gold `public`) are
set aside in the headline figures (PromptVeil keeps them by design): a
prediction over one neither counts nor costs. The same holds for
unlabelled places (a city on its own). `--with-public` scores them as
gold values instead (results-with-public.json and tables).

Sets: eval (every class), probe (every class; false alarms: predictions
overlapping no gold value and no set-aside text, per 100 prompts), conll
(PERSON and ORG only; other classes left out), crypto (CRYPTO only).

95% intervals: percentile bootstrap over prompts, 1,000 resamples, the
same resamples for every tool (paired), seeded per group.

PromptVeil's headline predictions are the values a send masks (status
"masked"); values it only offers for review are not counted. Presidio's
headline uses every result (its default, no score threshold); a 0.5 cut is
reported as a sensitivity row (presidio@0.5).

Latency: per prompt, on the Kaggle machine for all three tools, and for
PromptVeil also on this machine when its local predictions exist.
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
RESAMPLES = 1000
SEED = 20270101

CLASSES = ("PERSON", "ORG", "ADDRESS", "EMAIL", "PHONE", "CARD", "BANK", "IP", "CRYPTO", "DOB", "NATIONAL_ID", "PASSPORT", "SECRET")
CLASS_NAMES = {
    "PERSON": "Person",
    "ORG": "Organisation",
    "ADDRESS": "Address / location",
    "EMAIL": "Email",
    "PHONE": "Phone",
    "CARD": "Card number",
    "BANK": "IBAN / bank account",
    "IP": "IP address",
    "CRYPTO": "Crypto address",
    "DOB": "Date of birth",
    "NATIONAL_ID": "National ID",
    "PASSPORT": "Passport",
    "SECRET": "API key / secret",
}
SET_CLASSES = {"eval": CLASSES, "probe": CLASSES, "conll": ("PERSON", "ORG"), "crypto": ("CRYPTO",)}

PROMPTVEIL_MAP = {
    "PERSON": "PERSON",
    "ORG": "ORG",
    "ADDRESS": "ADDRESS",
    "POSTCODE": "ADDRESS",
    "EMAIL": "EMAIL",
    "PHONE": "PHONE",
    "CARD": "CARD",
    "BANK": "BANK",
    "IP": "IP",
    "CRYPTO": "CRYPTO",
    "DOB": "DOB",
    "DATE": "DOB",
    "NATIONAL_ID": "NATIONAL_ID",
    "PASSPORT": "PASSPORT",
    "SECRET": "SECRET",
}
# Presidio's and LLM Guard's entity names (LLM Guard's regex variants end
# in _RE and map as their base name).
PRESIDIO_MAP = {
    "PERSON": "PERSON",
    "ORGANIZATION": "ORG",
    "ORG": "ORG",
    "LOCATION": "ADDRESS",
    "GPE": "ADDRESS",
    "ADDRESS": "ADDRESS",
    "EMAIL_ADDRESS": "EMAIL",
    "PHONE_NUMBER": "PHONE",
    "PHONE_NUMBER_ZH": "PHONE",
    "CREDIT_CARD": "CARD",
    "IBAN_CODE": "BANK",
    "US_BANK_NUMBER": "BANK",
    "IP_ADDRESS": "IP",
    "CRYPTO": "CRYPTO",
    "DATE_TIME": "DOB",
    "US_PASSPORT": "PASSPORT",
    "UK_PASSPORT": "PASSPORT",
    "IN_PASSPORT": "PASSPORT",
    "IT_PASSPORT": "PASSPORT",
}
# Personal identity and tax numbers of people (not companies, vehicles or
# licences).
NATIONAL_IDS = {
    "US_SSN", "US_ITIN", "UK_NHS", "UK_NINO", "ES_NIF", "ES_NIE", "IT_FISCAL_CODE", "IT_IDENTITY_CARD",
    "IN_AADHAAR", "IN_PAN", "IN_VOTER", "SG_NRIC_FIN", "AU_TFN", "AU_MEDICARE", "PL_PESEL",
    "FI_PERSONAL_IDENTITY_CODE", "KR_RRN", "TH_TNIN", "NG_NIN", "CA_SIN", "BR_CPF", "ZA_ID", "FR_NIR",
    "DE_TAX_ID", "CN_RIC",
}
# Which tool entity covers each national ID format of the evaluation split.
SUBTYPE_ENTITIES = {
    "US_SSN": {"US_SSN"},
    "UK_NINO": {"UK_NINO"},
    "UK_NHS": {"UK_NHS"},
    "IN_AADHAAR": {"IN_AADHAAR"},
    "SG_NRIC": {"SG_NRIC_FIN"},
    "ES_DNI": {"ES_NIF"},
    "IT_CF": {"IT_FISCAL_CODE"},
    "CA_SIN": {"CA_SIN"},
    "BR_CPF": {"BR_CPF"},
    "CN_RIC": {"CN_RIC"},
    "ZA_ID": {"ZA_ID"},
    "FR_NIR": {"FR_NIR"},
    "DE_TAXID": {"DE_TAX_ID"},
}

TOOLS = ("promptveil", "presidio", "llmguard")
TOOL_NAMES = {
    "promptveil": "PromptVeil",
    "presidio": "Presidio",
    "llmguard": "LLM Guard",
    "presidio@0.5": "Presidio (score ≥ 0.5)",
    "promptveil-home-none": "PromptVeil (no home region)",
    "promptveil-public-masked": "PromptVeil (public names masked)",
}


def map_type(tool: str, raw: str) -> str | None:
    if tool.startswith("promptveil"):
        return PROMPTVEIL_MAP.get(raw)
    base = raw[:-3] if raw.endswith("_RE") else raw
    if base in NATIONAL_IDS:
        return "NATIONAL_ID"
    return PRESIDIO_MAP.get(base)


def read_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line]


def overlaps(a: dict, b: dict) -> bool:
    return a["start"] < b["end"] and b["start"] < a["end"]


# ------------------------------------------------------------ per prompt


def prompt_counts(record: dict, spans: list[dict], classes: tuple[str, ...], with_public: bool) -> dict:
    """Counts per class (arrays over CLASSES) and false alarms for one prompt."""
    gold = [g for g in record["gold"] if g["type"] in classes and (with_public or not g.get("public"))]
    aside = list(record["ignore"]) + ([] if with_public else [g for g in record["gold"] if g.get("public")])
    preds = []
    seen = set()
    for span in spans:
        if span["cls"] not in classes:
            continue
        key = (span["start"], span["end"], span["cls"])
        if key in seen:
            continue
        seen.add(key)
        same = [g for g in gold if g["type"] == span["cls"]]
        if not any(overlaps(span, g) for g in same) and any(overlaps(span, a) for a in aside):
            continue
        preds.append(span)
    index = {c: i for i, c in enumerate(CLASSES)}
    k = len(CLASSES)
    out = {name: np.zeros(k, dtype=np.int64) for name in ("gold", "pred", "exact_gold", "exact_pred", "over_gold", "over_pred")}
    for g in gold:
        i = index[g["type"]]
        same = [p for p in preds if p["cls"] == g["type"]]
        out["gold"][i] += 1
        out["exact_gold"][i] += any(p["start"] == g["start"] and p["end"] == g["end"] for p in same)
        out["over_gold"][i] += any(overlaps(p, g) for p in same)
    false_alarms = np.zeros(k, dtype=np.int64)
    for p in preds:
        i = index[p["cls"]]
        same = [g for g in gold if g["type"] == p["cls"]]
        out["pred"][i] += 1
        out["exact_pred"][i] += any(p["start"] == g["start"] and p["end"] == g["end"] for g in same)
        out["over_pred"][i] += any(overlaps(p, g) for g in same)
        if not any(overlaps(p, g) for g in record["gold"]) and not any(overlaps(p, a) for a in aside):
            false_alarms[i] += 1
    out["false_alarms"] = false_alarms
    return out


def stack(rows: list[dict]) -> dict[str, np.ndarray]:
    return {name: np.stack([r[name] for r in rows]) for name in rows[0]}


# --------------------------------------------------------------- metrics


def prf(correct_pred, pred, found_gold, gold):
    """Precision, recall and F1 (fractions; NaN where undefined: no
    prediction for precision, no gold value for recall and F1)."""
    correct_pred, pred, found_gold, gold = (np.asarray(a, dtype=float) for a in (correct_pred, pred, found_gold, gold))
    with np.errstate(invalid="ignore", divide="ignore"):
        p = np.where(pred > 0, correct_pred / pred, np.nan)
        r = np.where(gold > 0, found_gold / gold, np.nan)
        both = np.nan_to_num(p) + np.nan_to_num(r)
        f = np.where(gold > 0, np.where(both > 0, 2 * np.nan_to_num(p) * np.nan_to_num(r) / both, 0.0), np.nan)
    return p, r, f


def weights(n: int, group: str) -> np.ndarray:
    """Resample weights (RESAMPLES × n): how often each prompt is drawn."""
    rng = np.random.default_rng([SEED, *group.encode("utf-8")])
    draws = rng.integers(0, n, size=(RESAMPLES, n))
    w = np.zeros((RESAMPLES, n), dtype=np.int64)
    for b in range(RESAMPLES):
        w[b] = np.bincount(draws[b], minlength=n)
    return w


def summarise(c: dict[str, np.ndarray], mask: np.ndarray | None, w: np.ndarray) -> dict:
    """Point estimates and intervals; `mask` picks classes (None: all)."""
    pick = (lambda a: a.sum(axis=-1)) if mask is None else (lambda a: a[..., mask].sum(axis=-1))
    out = {}
    for mode, cp, cg in (("exact", "exact_pred", "exact_gold"), ("overlap", "over_pred", "over_gold")):
        point = prf(pick(c[cp]).sum(), pick(c["pred"]).sum(), pick(c[cg]).sum(), pick(c["gold"]).sum())
        boot = prf(w @ pick(c[cp]), w @ pick(c["pred"]), w @ pick(c[cg]), w @ pick(c["gold"]))
        entry = {}
        for name, value, sample in zip(("p", "r", "f1"), point, boot):
            finite = sample[~np.isnan(sample)]
            entry[name] = None if np.isnan(value) else round(float(value) * 100, 2)
            entry[f"{name}_ci"] = None if finite.size == 0 or np.isnan(value) else [round(float(np.percentile(finite, 2.5)) * 100, 2), round(float(np.percentile(finite, 97.5)) * 100, 2)]
        out[mode] = entry
    out["gold"] = int(pick(c["gold"]).sum())
    out["pred"] = int(pick(c["pred"]).sum())
    return out


# ------------------------------------------------------------------ main


def load_predictions(folder: Path, tool: str, set_name: str) -> dict[str, dict]:
    path = folder / tool / f"{set_name}.jsonl"
    if not path.exists():
        return {}
    return {row["id"]: row for row in read_jsonl(path)}


def tool_spans(tool: str, row: dict | None) -> list[dict]:
    if row is None:
        return []
    out = []
    for span in row["spans"]:
        if tool.startswith("promptveil") and span.get("status") != "masked":
            continue
        if tool == "presidio@0.5" and span.get("score", 1.0) < 0.5:
            continue
        cls = map_type(tool.split("@")[0], span["type"])
        if cls is not None:
            out.append({"start": span["start"], "end": span["end"], "cls": cls})
    return out


def unmapped_types(tool: str, rows: dict[str, dict]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for row in rows.values():
        for span in row["spans"]:
            if map_type(tool, span["type"]) is None:
                counts[span["type"]] = counts.get(span["type"], 0) + 1
    return dict(sorted(counts.items()))


def latency(rows: dict[str, dict]) -> dict | None:
    if not rows:
        return None
    ms = np.array([row["ms"] for row in rows.values()], dtype=float)
    return {"prompts": int(ms.size), "median": round(float(np.median(ms)), 2), "p95": round(float(np.percentile(ms, 95)), 2), "mean": round(float(ms.mean()), 2)}


def supported_classes(tool: str, meta: dict) -> set[str]:
    if tool.startswith("promptveil"):
        return set(CLASSES)
    if tool.startswith("presidio"):
        names = meta.get("supportedEntities", [])
    else:
        names = meta.get("defaults", {}).get("default_entity_types", [])
    return {cls for cls in (map_type(tool, name) for name in names) if cls is not None}


def supported_subtypes(tool: str, meta: dict) -> set[str]:
    if tool.startswith("promptveil"):
        return set(SUBTYPE_ENTITIES)
    if tool.startswith("presidio"):
        names = set(meta.get("supportedEntities", []))
    else:
        names = {n[:-3] if n.endswith("_RE") else n for n in meta.get("defaults", {}).get("default_entity_types", [])}
    return {subtype for subtype, entities in SUBTYPE_ENTITIES.items() if entities & names}


def score(inputs: Path, kaggle: Path, local: Path, with_public: bool) -> dict:
    sets = {name: read_jsonl(inputs / f"{name}.jsonl") for name in SET_CLASSES}
    tools = [*TOOLS, "presidio@0.5"]
    sources = {tool: kaggle for tool in tools}
    # PromptVeil's model runs on the WASM runtime, the same numbers on every
    # machine: the Kaggle run is the headline, a local run (when present) is
    # compared with it below.
    for extra in ("promptveil-home-none", "promptveil-public-masked"):
        if (kaggle / extra).exists():
            tools.append(extra)
            sources[extra] = kaggle
    metas = {}
    for tool in tools:
        meta_path = sources[tool] / tool.split("@")[0] / "meta.json"
        metas[tool] = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.exists() else {}
    results: dict = {"tools": {t: TOOL_NAMES[t] for t in tools}, "classes": CLASS_NAMES, "sets": {}, "withPublic": with_public}
    for set_name, records in sets.items():
        classes = SET_CLASSES[set_name]
        set_out: dict = {"prompts": len(records), "tools": {}}
        groups: dict[str, np.ndarray] = {"all": np.ones(len(records), dtype=bool)}
        if set_name == "eval":
            for region in sorted({r["region"] for r in records}):
                groups[f"region:{region}"] = np.array([r["region"] == region for r in records])
            for subtype in SUBTYPE_ENTITIES:
                groups[f"subtype:{subtype}"] = np.array([any(g.get("subtype") == subtype for g in r["gold"]) for r in records])
        if set_name == "probe":
            for category in sorted({r["category"] for r in records}):
                groups[f"category:{category}"] = np.array([r["category"] == category for r in records])
        group_weights = {name: weights(int(mask.sum()), f"{set_name}:{name}") for name, mask in groups.items()}
        for tool in tools:
            rows = load_predictions(sources[tool], tool.split("@")[0], set_name)
            if not rows:
                continue
            counts = stack([prompt_counts(r, tool_spans(tool, rows.get(r["id"])), classes, with_public) for r in records])
            missing = sum(1 for r in records if r["id"] not in rows)
            tool_out: dict = {"missing": missing, "groups": {}, "byClass": {}}
            for name, mask in groups.items():
                sub = {k: v[mask] for k, v in counts.items()}
                w = group_weights[name]
                if name.startswith("subtype:"):
                    # Only the national ID values of that format count.
                    subtype = name.split(":", 1)[1]
                    sub_records = [r for r, m in zip(records, mask) if m]
                    only = [{**r, "gold": [g for g in r["gold"] if g.get("subtype") == subtype]} for r in sub_records]
                    sub = stack([prompt_counts(r, tool_spans(tool, rows.get(r["id"])), ("NATIONAL_ID",), with_public) for r in only])
                    found = int(sub["over_gold"].sum())
                    tool_out["groups"][name] = {"gold": int(sub["gold"].sum()), "found_overlap": found, "found_exact": int(sub["exact_gold"].sum())}
                    continue
                tool_out["groups"][name] = summarise(sub, None, w)
                if set_name == "probe":
                    fa = sub["false_alarms"].sum(axis=1)
                    n = int(mask.sum())
                    boot = (w @ fa) / n * 100
                    name_free = np.array([not r["gold"] for r, m in zip(records, mask) if m])
                    tool_out["groups"][name]["falseAlarmsPer100"] = round(float(fa.sum()) / n * 100, 2)
                    tool_out["groups"][name]["falseAlarmsPer100_ci"] = [round(float(np.percentile(boot, 2.5)), 2), round(float(np.percentile(boot, 97.5)), 2)]
                    tool_out["groups"][name]["nameFreePrompts"] = int(name_free.sum())
                    tool_out["groups"][name]["nameFreeWithFalseAlarm"] = int(((fa > 0) & name_free).sum())
                    tool_out["groups"][name]["falseAlarmsByClass"] = {CLASSES[i]: int(v) for i, v in enumerate(sub["false_alarms"].sum(axis=0)) if v}
            w = group_weights["all"]
            for i, cls in enumerate(CLASSES):
                if cls not in classes:
                    continue
                mask = np.zeros(len(CLASSES), dtype=bool)
                mask[i] = True
                tool_out["byClass"][cls] = summarise(counts, mask, w)
            tool_out["latencyMs"] = latency(rows)
            tool_out["unmappedTypes"] = unmapped_types(tool.split("@")[0], rows)
            set_out["tools"][tool] = tool_out
        results["sets"][set_name] = set_out
    results["coverage"] = {tool: {"classes": sorted(supported_classes(tool, metas[tool])), "nationalIds": sorted(supported_subtypes(tool, metas[tool]))} for tool in tools}
    # Latency on the same (Kaggle) machine, and PromptVeil on this one.
    results["latency"] = {}
    for tool in TOOLS:
        results["latency"][tool] = {s: latency(load_predictions(kaggle, tool, s)) for s in SET_CLASSES}
    results["latency"]["promptveil-local"] = {s: latency(load_predictions(local, "promptveil", s)) for s in SET_CLASSES}
    # The same code on both machines should give the same spans.
    same = total = 0
    for s in SET_CLASSES:
        here, there = load_predictions(local, "promptveil", s), load_predictions(kaggle, "promptveil", s)
        for key, row in here.items():
            if key in there:
                total += 1
                same += row["spans"] == there[key]["spans"]
    results["promptveilSameOnBothMachines"] = {"prompts": total, "identical": same}
    results["meta"] = metas
    environment = kaggle.parent / "environment.json"
    if environment.exists():
        results["kaggleEnvironment"] = json.loads(environment.read_text(encoding="utf-8"))
    results["inputs"] = json.loads((inputs / "inputs.json").read_text(encoding="utf-8"))
    return results


# ---------------------------------------------------------------- tables


def fmt(entry: dict | None, key: str) -> str:
    if entry is None or entry.get(key) is None:
        return "—"
    ci = entry.get(f"{key}_ci")
    return f"{entry[key]:.1f} ({ci[0]:.1f}–{ci[1]:.1f})" if ci else f"{entry[key]:.1f}"


def write_tables(results: dict, out: Path, suffix: str) -> list[str]:
    md: list[str] = []
    tools = list(results["tools"])
    rows_overall = []
    for set_name, set_out in results["sets"].items():
        for tool in tools:
            t = set_out["tools"].get(tool)
            if t is None:
                continue
            g = t["groups"]["all"]
            rows_overall.append([set_name, results["tools"][tool], g["gold"], g["pred"], *(fmt(g[m], k) for m in ("exact", "overlap") for k in ("p", "r", "f1"))])
    header = ["Set", "Tool", "Gold", "Predicted", "Exact P", "Exact R", "Exact F1", "Overlap P", "Overlap R", "Overlap F1"]
    write_csv(out / f"overall{suffix}.csv", header, rows_overall)
    md += ["## Overall (micro-averaged, 95% bootstrap intervals)", "", *table(header, rows_overall), ""]

    rows_class = []
    for set_name in ("eval", "crypto"):
        set_out = results["sets"][set_name]
        for cls in SET_CLASSES[set_name]:
            row = [set_name, CLASS_NAMES[cls]]
            for tool in TOOLS:
                t = set_out["tools"].get(tool)
                entry = None if t is None else t["byClass"].get(cls)
                row += [fmt(None if entry is None else entry["exact"], "f1"), fmt(None if entry is None else entry["overlap"], "f1")]
            rows_class.append(row)
    header_class = ["Set", "Type", *(f"{results['tools'][t]} {m}" for t in TOOLS for m in ("exact F1", "overlap F1"))]
    write_csv(out / f"by-type{suffix}.csv", header_class, rows_class)
    md += ["## F1 per type (evaluation split; crypto supplement)", "", *table(header_class, rows_class), ""]

    rows_region = []
    for name, _ in results["sets"]["eval"]["tools"]["promptveil"]["groups"].items():
        if not name.startswith("region:"):
            continue
        row = [name.split(":", 1)[1]]
        for tool in TOOLS:
            t = results["sets"]["eval"]["tools"].get(tool)
            row += [fmt(None if t is None else t["groups"][name]["exact"], "f1"), fmt(None if t is None else t["groups"][name]["overlap"], "f1")]
        rows_region.append(row)
    header_region = ["Region", *(f"{results['tools'][t]} {m}" for t in TOOLS for m in ("exact F1", "overlap F1"))]
    write_csv(out / f"by-region{suffix}.csv", header_region, rows_region)
    md += ["## F1 per region (evaluation split, every type)", "", *table(header_region, rows_region), ""]

    rows_ids = []
    for subtype in SUBTYPE_ENTITIES:
        row = [subtype]
        for tool in TOOLS:
            t = results["sets"]["eval"]["tools"].get(tool)
            g = None if t is None else t["groups"].get(f"subtype:{subtype}")
            supported = subtype in results["coverage"].get(tool, {}).get("nationalIds", [])
            row.append("—" if g is None else f"{g['found_overlap']}/{g['gold']}" + ("" if supported else " (no recogniser)"))
        rows_ids.append(row)
    header_ids = ["National ID", *(f"{results['tools'][t]} found (overlap)" for t in TOOLS)]
    write_csv(out / f"national-ids{suffix}.csv", header_ids, rows_ids)
    md += ["## National IDs found per format (evaluation split)", "", *table(header_ids, rows_ids), ""]

    rows_cov = []
    for cls in CLASSES:
        row = [CLASS_NAMES[cls]]
        for tool in TOOLS:
            supported = cls in results["coverage"].get(tool, {}).get("classes", [])
            set_name = "crypto" if cls == "CRYPTO" else "eval"
            t = results["sets"][set_name]["tools"].get(tool)
            entry = None if t is None else t["byClass"].get(cls)
            recall = None if entry is None else entry["overlap"]["r"]
            row.append(("not detected" if not supported else "—" if recall is None else f"{recall:.1f}"))
        rows_cov.append(row)
    header_cov = ["Type", *(f"{results['tools'][t]} recall (overlap)" for t in TOOLS)]
    write_csv(out / f"coverage{suffix}.csv", header_cov, rows_cov)
    md += ["## Coverage: overlap recall per type (\"not detected\": no recogniser in the default configuration; \"—\": no gold value of the type)", "", *table(header_cov, rows_cov), ""]

    rows_fa = []
    probe = results["sets"]["probe"]
    for name in probe["tools"]["promptveil"]["groups"]:
        row = [name.replace("category:", "")]
        for tool in TOOLS:
            t = probe["tools"].get(tool)
            g = None if t is None else t["groups"][name]
            if g is None:
                row.append("—")
                continue
            ci = g["falseAlarmsPer100_ci"]
            free = f"; {g['nameFreeWithFalseAlarm']}/{g['nameFreePrompts']} name-free prompts" if g["nameFreePrompts"] else ""
            row.append(f"{g['falseAlarmsPer100']:.1f} ({ci[0]:.1f}–{ci[1]:.1f}){free}")
        rows_fa.append(row)
    header_fa = ["Probe group", *(f"{results['tools'][t]} false alarms per 100 prompts" for t in TOOLS)]
    write_csv(out / f"false-alarms{suffix}.csv", header_fa, rows_fa)
    md += ["## False alarms on the probe set (per 100 prompts, 95% interval; name-free prompts with any false alarm)", "", *table(header_fa, rows_fa), ""]

    rows_lat = []
    for tool, per_set in results["latency"].items():
        for set_name, value in per_set.items():
            if value is None:
                continue
            label = "PromptVeil (this PC)" if tool == "promptveil-local" else f"{results['tools'].get(tool, tool)} (Kaggle CPU)"
            rows_lat.append([label, set_name, value["prompts"], value["median"], value["p95"], value["mean"]])
    header_lat = ["Tool (machine)", "Set", "Prompts", "Median ms", "p95 ms", "Mean ms"]
    write_csv(out / f"latency{suffix}.csv", header_lat, rows_lat)
    md += ["## Latency per prompt", "", *table(header_lat, rows_lat), ""]
    return md


def table(header: list[str], rows: list[list]) -> list[str]:
    lines = ["| " + " | ".join(header) + " |", "|" + "---|" * len(header)]
    lines += ["| " + " | ".join(str(c) for c in row) + " |" for row in rows]
    return lines


def write_csv(path: Path, header: list[str], rows: list[list]) -> None:
    with path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(header)
        writer.writerows(rows)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--inputs", type=Path, default=HERE / "out" / "inputs")
    parser.add_argument("--kaggle", type=Path, default=HERE / "out" / "kaggle" / "predictions")
    parser.add_argument("--local", type=Path, default=HERE / "out" / "predictions")
    parser.add_argument("--out", type=Path, default=HERE.parent / "results" / "benchmark")
    parser.add_argument("--with-public", action="store_true")
    args = parser.parse_args(argv)
    args.out.mkdir(parents=True, exist_ok=True)
    suffix = "-with-public" if args.with_public else ""
    results = score(args.inputs, args.kaggle, args.local, args.with_public)
    (args.out / f"results{suffix}.json").write_text(json.dumps(results, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    md = write_tables(results, args.out, suffix)
    (args.out / f"tables{suffix}.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    print(f"written to {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
