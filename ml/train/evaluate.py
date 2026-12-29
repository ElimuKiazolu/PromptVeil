"""Compares NER candidates on the evaluation split, model by model, with one
method for all of them (including candidates whose tokenizer the extension
cannot load yet): an ONNX model through onnxruntime on the CPU, each prompt
whole, words as the tokenizer splits them, a word's label from its first
piece (argmax, no threshold, as CoNLL figures are given), B-/I- grouped
leniently, entity punctuation trimmed at the ends; entity level, exact
character span and type, PERSON and ORG.

    ../convert/.venv/Scripts/python -I evaluate.py <name>=<export root> [...]

<export root> holds source/ (tokenizer, labels) and stage/model_quantized.onnx
(and fp32/model.onnx, measured with --fp32). Writes out/evaluate/<name>.json;
the extension's own figures (sentence by sentence, at the calibrated
threshold) come from extension/scripts/eval-ner.ts.
"""

from __future__ import annotations

import argparse
import json
import time
import unicodedata
from collections import defaultdict
from pathlib import Path

import numpy as np
import onnxruntime as ort
from transformers import AutoTokenizer

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
EVAL = ROOT / "eval" / "dataset" / "out" / "eval.jsonl"
KINDS = {"PER": "PERSON", "ORG": "ORG"}


def is_punctuation(ch: str) -> bool:
    return unicodedata.category(ch).startswith("P")


def trim(text: str, start: int, end: int) -> tuple[int, int]:
    while start < end and (text[start].isspace() or is_punctuation(text[start])):
        start += 1
    while end > start and (text[end - 1].isspace() or is_punctuation(text[end - 1])):
        # A full stop after a short word is part of it (Ltd., Co., Dr.).
        if text[end - 1] == "." and end - start >= 2:
            word = text[start : end - 1].split()[-1] if text[start : end - 1].split() else ""
            if 0 < len(word) <= 3 and word.isalpha():
                break
        end -= 1
    return start, end


def predict(session, tokenizer, labels: dict[int, str], text: str) -> set[tuple[int, int, str]]:
    encoded = tokenizer(text, return_offsets_mapping=True, truncation=True, max_length=512)
    ids = np.array([encoded["input_ids"]], dtype=np.int64)
    feed = {"input_ids": ids, "attention_mask": np.ones_like(ids), "token_type_ids": np.zeros_like(ids)}
    names = {item.name for item in session.get_inputs()}
    (logits,) = session.run(["logits"], {key: value for key, value in feed.items() if key in names})
    best = logits[0].argmax(-1)
    words: dict[int, list[int]] = {}
    first: dict[int, int] = {}
    for index, word in enumerate(encoded.word_ids()):
        if word is None:
            continue
        start, end = encoded["offset_mapping"][index]
        if word not in words:
            words[word] = [start, end]
            first[word] = index
        else:
            words[word][1] = end
    found: set[tuple[int, int, str]] = set()
    open_kind, open_start, open_end = None, 0, 0

    def close() -> None:
        if open_kind in KINDS:
            a, b = trim(text, open_start, open_end)
            if a < b:
                found.add((a, b, KINDS[open_kind]))

    for word in sorted(words):
        label = labels[int(best[first[word]])]
        prefix, _, kind = label.partition("-")
        start, end = words[word]
        if label == "O":
            close()
            open_kind = None
            continue
        if open_kind is None or prefix == "B" or kind != open_kind:
            close()
            open_kind, open_start = kind, start
        open_end = end
    close()
    return found


def score(tp: int, fp: int, fn: int) -> dict:
    p = tp / (tp + fp) if tp + fp else 0.0
    r = tp / (tp + fn) if tp + fn else 0.0
    return {"precision": round(100 * p, 2), "recall": round(100 * r, 2), "f1": round(100 * (2 * p * r / (p + r) if p + r else 0), 2), "gold": tp + fn}


def evaluate(root: Path, fp32: bool) -> dict:
    tokenizer = AutoTokenizer.from_pretrained(root / "source")
    config = json.loads((root / "source" / "config.json").read_text(encoding="utf-8"))
    labels = {int(k): v for k, v in config["id2label"].items()}
    model = root / ("fp32/model.onnx" if fp32 else "stage/model_quantized.onnx")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    session = ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])
    counts: dict[str, list[int]] = defaultdict(lambda: [0, 0, 0])
    started = time.time()
    records = [json.loads(line) for line in EVAL.read_text(encoding="utf-8").splitlines()]
    for record in records:
        gold = {(s["start"], s["end"], s["label"]) for s in record["spans"] if s["label"] in ("PERSON", "ORG")}
        pred = predict(session, tokenizer, labels, record["text"])
        keys = ["ALL", f"region:{record['region']}"] + [f"hard:{h}" for h in record["hard"] or ["none"]]
        for kind in ("PERSON", "ORG"):
            g = {x for x in gold if x[2] == kind}
            p = {x for x in pred if x[2] == kind}
            for key in [*keys, kind]:
                c = counts[key]
                c[0] += len(g & p)
                c[1] += len(p - g)
                c[2] += len(g - p)
    return {
        "model": str(model.relative_to(ROOT)).replace("\\", "/"),
        "bytes": model.stat().st_size,
        "seconds": round(time.time() - started, 1),
        "scores": {key: score(*value) for key, value in sorted(counts.items())},
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("models", nargs="+", metavar="name=root")
    parser.add_argument("--fp32", action="store_true")
    args = parser.parse_args(argv)
    out = HERE / "out" / "evaluate"
    out.mkdir(parents=True, exist_ok=True)
    for item in args.models:
        name, _, root = item.partition("=")
        result = evaluate(Path(root).resolve(), args.fp32)
        suffix = "-fp32" if args.fp32 else ""
        (out / f"{name}{suffix}.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8", newline="\n")
        regions = {k[7:]: v["f1"] for k, v in result["scores"].items() if k.startswith("region:")}
        print(f"{name}{suffix}: all {result['scores']['ALL']['f1']}, lowest region {min(regions.values())} ({min(regions, key=regions.get)}), {result['seconds']} s")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
