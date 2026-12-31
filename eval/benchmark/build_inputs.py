"""Builds the benchmark's inputs (P13): one JSON line per prompt, the same
bytes for every tool and on every machine.

    python -X utf8 build_inputs.py --conll <conll2003.zip> [--dataset <eval/dataset/out>] [--out out/inputs]

Sets:
- eval: the evaluation split of eval/dataset (eval.jsonl, checked against
  the SHA-256 in that folder's manifest.json; never trained on);
- probe: the benchmark's own probe set (probe.py, seed PROBE_SEED);
- conll: CoNLL-2003 English test (the shared task copy, checked against
  CONLL_SHA256; research use only, never committed), sentences with their
  words joined by single spaces, PERSON and ORG gold only (LOC and MISC
  are not scored);
- crypto: published crypto address examples in the benchmark's own
  templates (supplement.py; the evaluation split holds no crypto address).

Each line: id, set, region, script, category, hard (tags), text, gold
(start, end, type, optional subtype, optional public: a well-known public
figure or organisation) and ignore (unlabelled places: a city on its own,
which PromptVeil keeps by design and the dataset does not label). Offsets
are Unicode code points (Python string indices); the PromptVeil runner
converts them to UTF-16 code units for the extension and back.

Writes <out>/{eval,probe,conll,crypto}.jsonl and <out>/inputs.json (the files'
SHA-256, the source hashes and the counts).
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import probe  # noqa: E402
import supplement  # noqa: E402

PROBE_SEED = 20270101
CONLL_SHA256 = "96a104d174ddae7558bab603f19382c5fe02ff1da5c077a7f3ce2ced1578a2c3"


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def from_dataset(record: dict, set_name: str) -> dict:
    gold = []
    for span in record["spans"]:
        item = {"start": span["start"], "end": span["end"], "type": span["label"]}
        if "subtype" in span:
            item["subtype"] = span["subtype"]
        if span.get("public"):
            item["public"] = True
        gold.append(item)
    return {
        "id": record["id"],
        "set": set_name,
        "region": record["region"],
        "script": record["script"],
        "category": record["category"],
        "hard": record["hard"],
        "text": record["text"],
        "gold": gold,
        "ignore": [{"start": p["start"], "end": p["end"]} for p in record.get("places", [])],
    }


def conll_records(archive: bytes) -> list[dict]:
    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        lines = zf.read("test.txt").decode("utf-8").splitlines()
    out: list[dict] = []
    words: list[str] = []
    tags: list[str] = []

    def flush() -> None:
        if not words:
            return
        text = ""
        offsets = []
        for word in words:
            if text:
                text += " "
            offsets.append((len(text), len(text) + len(word)))
            text += word
        gold = []
        open_chunk: list | None = None

        def close() -> None:
            nonlocal open_chunk
            if open_chunk is not None and open_chunk[0] in ("PER", "ORG"):
                gold.append({"start": open_chunk[1], "end": open_chunk[2], "type": "PERSON" if open_chunk[0] == "PER" else "ORG"})
            open_chunk = None

        for (start, end), tag in zip(offsets, tags):
            if tag == "O":
                close()
                continue
            prefix, kind = tag.split("-", 1)
            # IOB1 and IOB2: a B-, or a change of type, starts a chunk.
            if prefix == "B" or open_chunk is None or open_chunk[0] != kind:
                close()
                open_chunk = [kind, start, end]
            else:
                open_chunk[2] = end
        close()
        out.append({
            "id": f"conll-{len(out):05d}",
            "set": "conll",
            "region": "CONLL",
            "script": "Latin",
            "category": "news",
            "hard": [],
            "text": text,
            "gold": gold,
            "ignore": [],
        })
        words.clear()
        tags.clear()

    for line in lines:
        if not line.strip():
            flush()
            continue
        columns = line.split(" ")
        if columns[0] == "-DOCSTART-":
            continue
        words.append(columns[0])
        tags.append(columns[-1])
    flush()
    return out


def dump(records: list[dict]) -> bytes:
    return "".join(json.dumps(r, ensure_ascii=False, sort_keys=True) + "\n" for r in records).encode("utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dataset", type=Path, default=HERE.parent / "dataset" / "out")
    parser.add_argument("--conll", type=Path, required=True, help="the CoNLL-2003 shared task zip")
    parser.add_argument("--out", type=Path, default=HERE / "out" / "inputs")
    args = parser.parse_args(argv)

    manifest = json.loads((args.dataset / "manifest.json").read_text(encoding="utf-8"))
    eval_bytes = (args.dataset / "eval.jsonl").read_bytes()
    if sha256(eval_bytes) != manifest["files"]["eval.jsonl"]:
        raise SystemExit("eval.jsonl differs from its manifest")
    archive = args.conll.read_bytes()
    if sha256(archive) != CONLL_SHA256:
        raise SystemExit("the CoNLL-2003 archive differs from the pinned one")

    checks = probe.check_templates()
    sets = {
        "eval": [from_dataset(json.loads(line), "eval") for line in eval_bytes.decode("utf-8").splitlines()],
        "probe": [from_dataset(r, "probe") for r in probe.generate(PROBE_SEED)],
        "conll": conll_records(archive),
        "crypto": supplement.generate(),
    }
    args.out.mkdir(parents=True, exist_ok=True)
    files = {}
    for name, records in sets.items():
        data = dump(records)
        (args.out / f"{name}.jsonl").write_bytes(data)
        files[f"{name}.jsonl"] = {"sha256": sha256(data), "prompts": len(records), "gold": sum(len(r["gold"]) for r in records)}
    summary = {
        "files": files,
        "sources": {"eval.jsonl": manifest["files"]["eval.jsonl"], "conll2003.zip": CONLL_SHA256, "datasetSeed": manifest["seed"], "probeSeed": PROBE_SEED},
        "probeChecks": checks,
    }
    (args.out / "inputs.json").write_bytes((json.dumps(summary, indent=2, sort_keys=True) + "\n").encode("utf-8"))
    for name, info in files.items():
        print(f"{name}: {info['prompts']} prompts, {info['gold']} gold spans, {info['sha256']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
