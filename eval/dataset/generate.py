"""Generates the multi-region labelled prompt dataset (P12).

    .venv/Scripts/python generate.py                     # defaults below
    .venv/Scripts/python generate.py --train-per-region 500 --out out-small

Writes <out>/eval.jsonl, <out>/train.jsonl and <out>/manifest.json, and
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
from promptgen.templates import skeleton
from promptgen.templates_eval import TEMPLATES as EVAL_TEMPLATES
from promptgen.templates_train import TEMPLATES as TRAIN_TEMPLATES

HERE = Path(__file__).resolve().parent
DEFAULT_SEED = 20261228
TEMPLATES = {"eval": EVAL_TEMPLATES, "train": TRAIN_TEMPLATES}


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


def check(records: dict[str, list[dict]]) -> dict:
    """The dataset's invariants; raises CheckError when one fails."""
    eval_sk = {skeleton(t.text) for t in EVAL_TEMPLATES}
    train_sk = {skeleton(t.text) for t in TRAIN_TEMPLATES}
    shared_templates = eval_sk & train_sk
    if shared_templates:
        raise CheckError(f"templates shared: {sorted(shared_templates)}")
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
    shared_words = words["eval"] & words["train"]
    if shared_words:
        raise CheckError(f"PERSON/ORG name words in both splits: {sorted(shared_words)[:20]}")
    return {
        "templates": {"eval": len(EVAL_TEMPLATES), "train": len(TRAIN_TEMPLATES), "shared": 0},
        "nameWords": {"eval": len(words["eval"]), "train": len(words["train"]), "shared": 0},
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
    ev, tr = manifest["stats"]["eval"], manifest["stats"]["train"]
    regions = [region.key for region in R.REGIONS]
    names = {region.key: region.name for region in R.REGIONS}
    region_rows = [
        [names[k], str(ev["byRegion"].get(k, 0)), str(tr["byRegion"].get(k, 0))] for k in regions
    ]
    label_rows = [[names[k]] + [str(ev["labelsByRegion"].get(k, {}).get(label, 0)) for label in LABELS] for k in regions]
    train_label_totals = Counter()
    for counts in tr["labelsByRegion"].values():
        train_label_totals.update(counts)
    eval_label_totals = Counter()
    for counts in ev["labelsByRegion"].values():
        eval_label_totals.update(counts)
    totals_rows = [[label, str(eval_label_totals[label]), str(train_label_totals[label])] for label in LABELS]
    hard_rows = [[h, str(ev["hard"].get(h, 0)), str(tr["hard"].get(h, 0))] for h in sorted(set(ev["hard"]) | set(tr["hard"]))]
    cat_rows = [[c, str(ev["categories"].get(c, 0)), str(tr["categories"].get(c, 0))] for c in sorted(set(ev["categories"]) | set(tr["categories"]))]
    locale_rows = [[loc, str(ev["locales"].get(loc, 0)), str(tr["locales"].get(loc, 0))] for loc in sorted(set(ev["locales"]) | set(tr["locales"]))]
    example_blocks = []
    for k in regions:
        record = examples[k]
        spans = ", ".join(f'{s["label"]} "{record["text"][s["start"]:s["end"]]}"' for s in record["spans"])
        quoted = "\n".join("> " + line for line in record["text"].split("\n"))
        example_blocks.append(f"**{names[k]}** ({record['locale']}, {record['template']})\n\n{quoted}\n\nSpans: {spans or 'none'}\n")
    checks = manifest["checks"]
    return f"""# Multi-region prompt dataset: data card

Generated by `eval/dataset/generate.py` (seed {manifest['seed']}). Every value is
fictional or published for documentation; nothing comes from real prompts.
The generated files are not in git: run the generator to rebuild them
(the manifest's SHA-256 identifies an exact build).

## Purpose

Evaluation of PromptVeil's on-device detection (PERSON, ORG, ADDRESS from the
model; the rule types for the end-to-end benchmark) across regions, and a
separate, larger training split for fine-tuning (P12). Prompts are English
chatbot requests with names, organisations and addresses from 14 regions.

## Build

- Python {manifest['python']}, Faker {manifest['packages']['Faker']}, phonenumbers {manifest['packages']['phonenumbers']}.
- Split sizes: {manifest['perRegion']['eval']} evaluation and {manifest['perRegion']['train']} training prompts per region.
- Files: eval.jsonl (SHA-256 `{manifest['files']['eval.jsonl']}`), train.jsonl (`{manifest['files']['train.jsonl']}`).
- Record fields: id, split, region, locale, script, category, template, hard (hard-case tags), text, spans (start, end, label, subtype, public), tokens, offsets, tags (BIO over every label; for NER training map labels other than {', '.join(NER_LABELS)} to O).

## Separation of the splits

- Templates: {checks['templates']['eval']} evaluation and {checks['templates']['train']} training templates, written separately; shared skeletons: {checks['templates']['shared']}.
- Names: every word of a PERSON or ORG value, and every word of an address's street, belongs to one split by a hash of its folded form (one word in four to evaluation). Structural words (street types, legal forms, kind words, titles, particles) are shared. Checked: PERSON/ORG name words {checks['nameWords']['eval']} (evaluation) and {checks['nameWords']['train']} (training), shared {checks['nameWords']['shared']}.
- Not separated: cities and postcodes inside addresses, the rule-type values (few published examples per type), and the structural words.

## Balance

Each region has the same number of prompts per split and uses each template
exactly as often as every other region (every template ±1 within a region),
so the label mix is the same across regions; differences come only from how
a region's locales write a value (a value split by a line break, a name
with one part).

{table(['Region', 'Evaluation', 'Training'], region_rows)}

### Labels per region (evaluation)

{table(['Region'] + list(LABELS), label_rows)}

### Labels in total

{table(['Label', 'Evaluation', 'Training'], totals_rows)}

### Hard cases (prompts)

{table(['Tag', 'Evaluation', 'Training'], hard_rows)}

- lowercase: names written in lower case (chat style).
- script: names in Han, Devanagari, Arabic or Thai script inside English prompts.
- word-name: a given name that is an ordinary word (Hope, Mark…), with ordinary-words prompts that use such words with no name at all.
- person-org: organisations named after people ("… & Sons", "… Foundation"), labelled ORG.
- public: public figures and well-known organisations, labelled with `public: true` (PromptVeil keeps them by design; score with and without).

### Categories

{table(['Category', 'Evaluation', 'Training'], cat_rows)}

### Locales

{table(['Locale', 'Evaluation', 'Training'], locale_rows)}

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

## Known limits

- English prompts only; names, organisations and addresses from other scripts appear inside English text.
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
    parser.add_argument("--train-per-region", type=int, default=3000)
    parser.add_argument("--out", type=Path, default=HERE / "out")
    parser.add_argument("--no-card", action="store_true", help="do not rewrite DATA-CARD.md")
    args = parser.parse_args(argv)
    records = {
        "eval": generate_split("eval", args.eval_per_region, args.seed),
        "train": generate_split("train", args.train_per_region, args.seed),
    }
    checks = check(records)
    args.out.mkdir(parents=True, exist_ok=True)
    files = {f"{split}.jsonl": write_jsonl(args.out / f"{split}.jsonl", items) for split, items in records.items()}
    manifest = {
        "seed": args.seed,
        "python": platform.python_version(),
        "packages": {name: version(name) for name in ("Faker", "phonenumbers")},
        "perRegion": {"eval": args.eval_per_region, "train": args.train_per_region},
        "files": files,
        "checks": checks,
        "stats": {split: stats(items) for split, items in records.items()},
    }
    (args.out / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    if not args.no_card:
        (HERE / "DATA-CARD.md").write_text(card(manifest, pick_examples(records["eval"])), encoding="utf-8", newline="\n")
    print(f"eval {len(records['eval'])}, train {len(records['train'])}; checks passed; {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
