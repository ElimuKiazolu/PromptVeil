"""Generates the multi-region labelled prompt dataset (P12).

    .venv/Scripts/python generate.py                     # defaults below
    .venv/Scripts/python generate.py --train-per-region 500 --out out-small

Writes <out>/eval.jsonl, <out>/validation.jsonl, <out>/train.jsonl,
<out>/probe-native.jsonl and <out>/manifest.json, and
rewrites DATA-CARD.md next to this file (counts, sources, licences, the
split checks and one example per region). Same seed, same Python and the
pinned packages: the same bytes (manifest SHA-256).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import platform
import random
import sys
from collections import Counter, defaultdict
from importlib.metadata import version
from pathlib import Path

from promptgen import regions as R
from promptgen import split as splits
from promptgen.render import LABELS, NER_LABELS, render
from promptgen.templates import Template, skeleton
from promptgen.templates_native import NATIVE
from promptgen.templates_eval import TEMPLATES as EVAL_TEMPLATES
from promptgen.templates_train import TEMPLATES as TRAIN_TEMPLATES
from promptgen.templates_validation import TEMPLATES as VALIDATION_TEMPLATES

HERE = Path(__file__).resolve().parent
DEFAULT_SEED = 20261228
TEMPLATES = {"eval": EVAL_TEMPLATES, "validation": VALIDATION_TEMPLATES, "train": TRAIN_TEMPLATES}
# Every template a split's records come from, the native-script ones
# included; "probe" is the independent native-script probe set.
ALL_TEMPLATES = {
    split: list(TEMPLATES.get(split, [])) + [t for sets in NATIVE.values() for t in sets.get(split, [])]
    for split in ("eval", "validation", "train", "probe")
}
SETS = tuple(ALL_TEMPLATES)
PAIRS = tuple((a, b) for i, a in enumerate(SETS) for b in SETS[i + 1 :])  # template skeletons

# Native-script prompts per locale: named templates filled this many times
# (half of them followed by a name-free sentence of the same set), and
# name-free prompts of one to three sentences. The probe set uses each
# name-free sentence once, on its own, and names from the evaluation share
# of the split rule (never in training or validation).
NATIVE_FILLS = {"train": 30, "validation": 8, "probe": 5}
NATIVE_PLAIN = {"train": 240, "validation": 24}
NAME_SPLIT = {"train": "train", "validation": "validation", "probe": "eval"}


class CheckError(RuntimeError):
    pass


def pick_locale(region: R.Region, rng: random.Random) -> R.LocaleSpec:
    return rng.choices(region.locales, weights=[spec.weight for spec in region.locales])[0]


def generate_split(split: str, per_region: int, seed: int) -> list[dict]:
    records: list[dict] = []
    templates = TEMPLATES[split]
    # One template order for every region, so each region uses each
    # template exactly as often as the others (and every template ±1).
    order_rng = random.Random(f"{seed}:{split}:order")
    order: list = []
    while len(order) < per_region:
        cycle = list(templates)
        order_rng.shuffle(cycle)
        order.extend(cycle)
    for region in R.REGIONS:
        rng = random.Random(f"{seed}:{split}:{region.key}")
        sources = {spec.key: R.Sources(spec, split, random.Random(f"{seed}:{split}:{region.key}:{spec.key}")) for spec in region.locales}
        for i in range(per_region):
            template = order[i]
            spec = pick_locale(region, rng)
            record = render(template, region, sources[spec.key], split, rng)
            record["id"] = f"{split}-{region.key}-{i:05d}"
            records.append(record)
    return records


def _native_locale(key: str) -> tuple[R.Region, R.LocaleSpec]:
    for region in R.REGIONS:
        for spec in region.locales:
            if spec.key == key:
                return region, spec
    raise KeyError(key)


def generate_native(split: str, seed: int) -> list[dict]:
    """Prompts written entirely in one locale's script (templates_native)."""
    records: list[dict] = []
    for key, sets in NATIVE.items():
        region, spec = _native_locale(key)
        rng = random.Random(f"{seed}:native:{split}:{key}")
        sources = R.Sources(spec, NAME_SPLIT[split], random.Random(f"{seed}:native:{split}:{key}:values"))
        named = [t for t in sets[split] if t.slots()]
        plain = [t for t in sets[split] if not t.slots()]
        joiner = "" if spec.script == "Han" else " "
        made: list[tuple[Template, str]] = []
        for template in named:
            for _ in range(NATIVE_FILLS[split]):
                if split != "probe" and rng.random() < 0.5:
                    extra = rng.choice(plain)
                    joined = Template(template.id, template.category, template.text + joiner + extra.text, hard=template.hard)
                    made.append((joined, f"{template.id}+{extra.id}"))
                else:
                    made.append((template, template.id))
        if split == "probe":
            made.extend((template, template.id) for template in plain)
        else:
            for _ in range(NATIVE_PLAIN[split]):
                parts = rng.sample(plain, rng.choice((1, 2, 3)))
                text = joiner.join(part.text for part in parts)
                made.append((Template(parts[0].id, "native", text, hard=parts[0].hard), "+".join(part.id for part in parts)))
        for i, (template, template_id) in enumerate(made):
            record = render(template, region, sources, NAME_SPLIT[split], rng)
            record["split"] = split
            record["template"] = template_id
            record["id"] = f"{split}-native-{key}-{i:05d}"
            records.append(record)
    return records


def check(records: dict[str, list[dict]]) -> dict:
    """The dataset's invariants; raises CheckError when one fails."""
    sk = {split: {skeleton(t.text) for t in templates} for split, templates in ALL_TEMPLATES.items()}
    for a, b in PAIRS:
        shared_templates = sk[a] & sk[b]
        if shared_templates:
            raise CheckError(f"templates shared by {a} and {b}: {sorted(shared_templates)}")
    words: dict[str, set[str]] = {}
    for split, items in records.items():
        found: set[str] = set()
        for record in items:
            if len(record["tokens"]) != len(record["tags"]) or len(record["tokens"]) != len(record["offsets"]):
                raise CheckError(f"{record['id']}: tokens and tags differ in length")
            for token, (a, b) in zip(record["tokens"], record["offsets"]):
                if record["text"][a:b] != token:
                    raise CheckError(f"{record['id']}: token offsets do not match the text")
            for span in record["spans"]:
                inside = [k for k, (a, b) in enumerate(record["offsets"]) if a >= span["start"] and b <= span["end"]]
                if not inside or record["offsets"][inside[0]][0] != span["start"] or record["offsets"][inside[-1]][1] != span["end"]:
                    raise CheckError(f"{record['id']}: span not on token boundaries")
                if span["label"] in ("PERSON", "ORG"):
                    found.update(splits.fold(w) for w in splits.name_words(record["text"][span["start"] : span["end"]]))
        words[split] = found
    # Evaluation and the probe set share no name word with training or
    # validation; validation may take training words where a locale's list
    # has none of its own (counted).
    for held_out in ("eval", "probe"):
        for other in ("train", "validation"):
            if held_out not in words or other not in words:
                continue
            shared_words = words[held_out] & words[other]
            if shared_words:
                raise CheckError(f"PERSON/ORG name words in {held_out} and {other}: {sorted(shared_words)[:20]}")
    return {
        "templates": {
            **{split: len(templates) for split, templates in TEMPLATES.items()},
            "native": {split: sum(len(sets.get(split, [])) for sets in NATIVE.values()) for split in ("train", "validation", "probe")},
            "shared": 0,
        },
        "nameWords": {
            **{split: len(found) for split, found in words.items()},
            "shared": 0,
            "validationAlsoTrain": len(words.get("validation", set()) & words.get("train", set())),
        },
    }


def write_jsonl(path: Path, items: list[dict]) -> str:
    data = "".join(json.dumps(item, ensure_ascii=False, sort_keys=True) + "\n" for item in items).encode("utf-8")
    path.write_bytes(data)
    return hashlib.sha256(data).hexdigest()


def stats(items: list[dict]) -> dict:
    by_region = Counter(r["region"] for r in items)
    labels: dict[str, Counter] = defaultdict(Counter)
    hard: Counter = Counter()
    categories: Counter = Counter()
    locales: Counter = Counter()
    public: Counter = Counter()
    for r in items:
        categories[r["category"]] += 1
        locales[r["locale"]] += 1
        hard.update(r["hard"])
        for span in r["spans"]:
            labels[r["region"]][span["label"]] += 1
            if span.get("public"):
                public[span["label"]] += 1
    return {
        "prompts": len(items),
        "byRegion": dict(by_region),
        "labelsByRegion": {k: dict(v) for k, v in labels.items()},
        "hard": dict(hard),
        "categories": dict(categories),
        "locales": dict(locales),
        "public": dict(public),
    }


def table(header: list[str], rows: list[list[str]]) -> str:
    lines = ["| " + " | ".join(header) + " |", "|" + "---|" * len(header)]
    lines += ["| " + " | ".join(row) + " |" for row in rows]
    return "\n".join(lines)


def card(manifest: dict, examples: dict[str, dict]) -> str:
    ev, va, tr = manifest["stats"]["eval"], manifest["stats"]["validation"], manifest["stats"]["train"]
    regions = [region.key for region in R.REGIONS]
    names = {region.key: region.name for region in R.REGIONS}
    region_rows = [
        [names[k], str(ev["byRegion"].get(k, 0)), str(va["byRegion"].get(k, 0)), str(tr["byRegion"].get(k, 0))] for k in regions
    ]
    label_rows = [[names[k]] + [str(ev["labelsByRegion"].get(k, {}).get(label, 0)) for label in LABELS] for k in regions]
    train_label_totals = Counter()
    for counts in tr["labelsByRegion"].values():
        train_label_totals.update(counts)
    eval_label_totals = Counter()
    for counts in ev["labelsByRegion"].values():
        eval_label_totals.update(counts)
    validation_label_totals = Counter()
    for counts in va["labelsByRegion"].values():
        validation_label_totals.update(counts)
    totals_rows = [[label, str(eval_label_totals[label]), str(validation_label_totals[label]), str(train_label_totals[label])] for label in LABELS]

    def three(key: str) -> list[list[str]]:
        keys = sorted(set(ev[key]) | set(va[key]) | set(tr[key]))
        return [[k, str(ev[key].get(k, 0)), str(va[key].get(k, 0)), str(tr[key].get(k, 0))] for k in keys]

    hard_rows = three("hard")
    cat_rows = three("categories")
    locale_rows = three("locales")
    example_blocks = []
    for k in regions:
        record = examples[k]
        spans = ", ".join(f'{s["label"]} "{record["text"][s["start"]:s["end"]]}"' for s in record["spans"])
        quoted = "\n".join("> " + line for line in record["text"].split("\n"))
        example_blocks.append(f"**{names[k]}** ({record['locale']}, {record['template']})\n\n{quoted}\n\nSpans: {spans or 'none'}\n")
    checks = manifest["checks"]
    native = manifest["nativeCounts"]  # per locale
    fills = NATIVE_FILLS
    return f"""# Multi-region prompt dataset: data card

Generated by `eval/dataset/generate.py` (seed {manifest['seed']}). Every value is
fictional or published for documentation; nothing comes from real prompts.
The generated files are not in git: run the generator to rebuild them
(the manifest's SHA-256 identifies an exact build).

## Purpose

Evaluation of PromptVeil's on-device detection (PERSON, ORG, ADDRESS from the
model; the rule types for the end-to-end benchmark) across regions, and a
separate, larger training split for fine-tuning (P12) with a validation
split for choosing checkpoints and calibrating thresholds. Prompts are English
chatbot requests with names, organisations and addresses from 14 regions;
training and validation also hold prompts written entirely in Chinese,
Arabic, Hindi or Thai, and a separate probe set of such prompts measures
false alarms and recall there independently.

## Build

- Python {manifest['python']}, Faker {manifest['packages']['Faker']}, phonenumbers {manifest['packages']['phonenumbers']}.
- Split sizes: {manifest['perRegion']['eval']} evaluation, {manifest['perRegion']['validation']} validation and {manifest['perRegion']['train']} training prompts per region.
- Native-script prompts (whole prompts in one locale's script; `promptgen/templates_native.py`), per locale zh_CN, ar_EG, hi_IN and th_TH: {native['train']} in training and {native['validation']} in validation, on top of the region cycle; named templates are filled {fills['train']} and {fills['validation']} times (half of them followed by a name-free sentence of the same set), name-free prompts join one to three sentences. Probe set (probe-native.jsonl, never uploaded or trained on): per locale each of its 42 name-free sentences once and its 8 named templates {fills['probe']} times each, names from the evaluation share.
- Files: eval.jsonl (SHA-256 `{manifest['files']['eval.jsonl']}`), validation.jsonl (`{manifest['files']['validation.jsonl']}`), train.jsonl (`{manifest['files']['train.jsonl']}`), probe-native.jsonl (`{manifest['files']['probe-native.jsonl']}`).
- Record fields: id, split, region, locale, script, category, template, hard (hard-case tags), text, spans (start, end, label, subtype, public), places (unlabelled cities on their own: start, end), tokens, offsets, tags (BIO over every label; for NER training map labels other than {', '.join(NER_LABELS)} to O).

## Separation of the splits

- Templates: {checks['templates']['eval']} evaluation, {checks['templates']['validation']} validation and {checks['templates']['train']} training templates, written separately, and native-script templates ({checks['templates']['native']['train']} training, {checks['templates']['native']['validation']} validation, {checks['templates']['native']['probe']} probe); skeletons shared by any two sets: {checks['templates']['shared']}.
- Names: every word of a PERSON or ORG value, and every word of an address's street, belongs to one split by a hash of its folded form (one word in four to evaluation, one in eight to validation, the rest to training; the evaluation share is the same as before the validation split was added). Structural words (street types, legal forms, kind words, titles, particles) are shared. Checked: PERSON/ORG name words {checks['nameWords']['eval']} (evaluation), {checks['nameWords']['validation']} (validation) and {checks['nameWords']['train']} (training), shared between evaluation and the others {checks['nameWords']['shared']}. Validation draws training words where a locale's list has none in its own share: {checks['nameWords']['validationAlsoTrain']} of its words also occur in training (it chooses checkpoints and thresholds, never reports results).
- Not separated: cities and postcodes inside addresses, the rule-type values (few published examples per type), and the structural words.

## Balance

Each region has the same number of prompts per split and uses each template
exactly as often as every other region (every template ±1 within a region),
so the label mix is the same across regions; differences come only from how
a region's locales write a value (a value split by a line break, a name
with one part).

{table(['Region', 'Evaluation', 'Validation', 'Training'], region_rows)}

### Labels per region (evaluation)

{table(['Region'] + list(LABELS), label_rows)}

### Labels in total

{table(['Label', 'Evaluation', 'Validation', 'Training'], totals_rows)}

### Hard cases (prompts)

{table(['Tag', 'Evaluation', 'Validation', 'Training'], hard_rows)}

- lowercase: names written in lower case (chat style).
- script: names in Han, Devanagari, Arabic or Thai script inside English prompts.
- word-name: a given name that is an ordinary word (Hope, Mark…), with ordinary-words prompts that use such words with no name at all.
- person-org: organisations named after people ("… & Sons", "… Foundation"), labelled ORG.
- public: public figures and well-known organisations, labelled with `public: true` (PromptVeil keeps them by design; score with and without).
- native: a prompt written entirely in Chinese, Arabic, Hindi or Thai (training, validation and the probe set only); native-no-name: such a prompt with no name at all.

### Categories

{table(['Category', 'Evaluation', 'Validation', 'Training'], cat_rows)}

### Locales

{table(['Locale', 'Evaluation', 'Validation', 'Training'], locale_rows)}

## Sources and licences

| Source | Used for | Licence |
|---|---|---|
| Faker {manifest['packages']['Faker']} (Python) | names, organisations, streets, cities and postcodes for most locales; pinyin names | MIT |
| extension/public/data en_SG, en_ZA (faker-js and open data; credits in extension/public/licenses/OPEN-DATA-CREDITS.txt) | Singapore and English-speaking South African names, streets, localities, legal forms | MIT (faker-js), CC0 (Wikidata), Singapore Open Data Licence 1.0 (URA road names), CC BY 4.0 (GeoNames) |
| extension/opendata/public-names (Wikidata, ≥ 100 sitelinks) | public figures | CC0 |
| phonenumbers {manifest['packages']['phonenumbers']} (libphonenumber metadata) | example phone numbers per region | Apache-2.0 |
| SWIFT IBAN Registry examples | IBANs | published examples |
| Published national ID examples (extension/tests/fixtures/identities.json, python-stdnum documentation, the issuers' own examples) | national IDs | published examples |
| Generated in memory | cards (Luhn-valid, not published test numbers), secrets in vendor formats, public IPv4 addresses, dates of birth, example-domain emails | — |

## Training use (P12) and other datasets considered

The NER model of P12 (ml/train) trains on this dataset's training split and
CoNLL-2003; it chooses checkpoints and calibrates thresholds on the
validation split and CoNLL-2003 valid; the evaluation split is never
uploaded or trained on and is read only to report results. For NER training (ml/train/kaggle/train.py) PERSON maps to PER, ORG to
ORG, and the words of ADDRESS spans and of unlabelled cities to LOC
(CoNLL's convention for addresses), except words with digits or without
letters (house numbers, postcodes), which are O; rule types are O.

| Dataset | Use | Licence and terms | Decision |
|---|---|---|---|
| This dataset (training and validation splits) | training, checkpoint choice, calibration | generated here; sources above | used |
| CoNLL-2003 English (Tjong Kim Sang and De Meulder 2003; https://data.deepai.org/conll2003.zip, SHA-256 96a104d1…78a2c3) | training (train), checkpoint choice and calibration (valid), reporting (test) | Reuters Corpus (RCV1) texts, copyright Reuters / Thomson Reuters, available for research under the Reuters Corpus agreements (NIST); the shared task distributes the annotations; results are published widely | used: research use and publication of results allowed. Shipping a model trained on it in a commercial product is a separate question for the store submission (the interim model's base was trained on it too) |
| ai4privacy pii-masking-300k / 400k | — | "AI4Privacy Dataset and Derivative Products License": academic and non-commercial use only; derivative works, redistribution and uploads need written permission | not used (a shipped model is a derivative work) |
| ai4privacy open-pii-masking-500k | — | card metadata says CC BY 4.0, but its licensing section puts use and derivative works under the Llama 3.1 / 3.3 Community Licence (models trained on it must carry "Llama" in their name, "Built with Llama" notices) and says commercial use may need written permission | not used (terms conflict; obligations on any model trained on it) |
| Tatoeba sentences, 29 languages (ml/train/corpus-sources.json) | choosing the pruned model's vocabulary only (never trained on) | CC BY 2.0 FR | used for vocabulary selection |

## Known limits

- The evaluation split holds English prompts only; names, organisations and addresses from other scripts appear inside English text. Prompts written in other scripts are measured on the probe set, which is small (82 prompts per locale) and hand-written.
- Singapore and English-speaking South Africa draw on the extension's own word lists, which its dictionary name finder also reads: scores there may be optimistic.
- Faker has no Egyptian names: the Arabic names are Faker's ar_SA. Nigerian, Kenyan, Ghanaian and Egyptian addresses are built from fixed city lists; Faker's addresses there are English placeholders.
- National IDs, phones and IBANs come from a few published examples per region (written in several layouts), so they measure formats more than variety.
- Templates are hand-written; real prompts are messier (typos, pasted documents, long threads).

## One example per region (evaluation)

{chr(10).join(example_blocks)}"""


def pick_examples(items: list[dict]) -> dict[str, dict]:
    """One example per region for the card: a different template each,
    with a person and an organisation or address, and only values that may
    sit in git: no secret (vendor-format tokens would look like leaked
    keys), card or IP address (random, not published examples)."""
    examples: dict[str, dict] = {}
    used: set[str] = set()
    for record in items:
        labels = {span["label"] for span in record["spans"]}
        if record["region"] in examples or record["template"] in used or labels & {"SECRET", "CARD", "IP"}:
            continue
        if "PERSON" in labels and labels & {"ORG", "ADDRESS"}:
            examples[record["region"]] = record
            used.add(record["template"])
    return examples


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--seed", type=int, default=DEFAULT_SEED)
    parser.add_argument("--eval-per-region", type=int, default=120)
    parser.add_argument("--validation-per-region", type=int, default=200)
    parser.add_argument("--train-per-region", type=int, default=3000)
    parser.add_argument("--out", type=Path, default=HERE / "out")
    parser.add_argument("--no-card", action="store_true", help="do not rewrite DATA-CARD.md")
    args = parser.parse_args(argv)
    records = {
        "eval": generate_split("eval", args.eval_per_region, args.seed),
        "validation": generate_split("validation", args.validation_per_region, args.seed) + generate_native("validation", args.seed),
        "train": generate_split("train", args.train_per_region, args.seed) + generate_native("train", args.seed),
        "probe": generate_native("probe", args.seed),
    }
    checks = check(records)
    args.out.mkdir(parents=True, exist_ok=True)
    names = {"eval": "eval.jsonl", "validation": "validation.jsonl", "train": "train.jsonl", "probe": "probe-native.jsonl"}
    files = {names[split]: write_jsonl(args.out / names[split], items) for split, items in records.items()}
    manifest = {
        "seed": args.seed,
        "python": platform.python_version(),
        "packages": {name: version(name) for name in ("Faker", "phonenumbers")},
        "perRegion": {"eval": args.eval_per_region, "validation": args.validation_per_region, "train": args.train_per_region},
        "files": files,
        "checks": checks,
        "stats": {split: stats(items) for split, items in records.items()},
        "nativeCounts": {split: sum("native" in r["hard"] for r in records[split]) // len(NATIVE) for split in ("train", "validation")},
    }
    (args.out / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    if not args.no_card:
        (HERE / "DATA-CARD.md").write_text(card(manifest, pick_examples(records["eval"])), encoding="utf-8", newline="\n")
    print(f"eval {len(records['eval'])}, validation {len(records['validation'])}, train {len(records['train'])}, probe {len(records['probe'])}; checks passed; {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
