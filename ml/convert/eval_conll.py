"""Entity-level evaluation of the fp32 export and the int8 model on CoNLL-2003.

Evaluation only: nothing is trained, and the dataset is never committed or
shipped. It is read from a local folder holding the CoNLL-2003 English files
(test.txt, valid.txt in the shared task's four-column format); see the model
card for the source and its terms.

Each sentence is tokenized as words (no truncation; a sentence over the
model's length is an error), every word takes the label of its first piece,
as the extension does, and the argmax label is used (no threshold, as in the
published figures). Entities are scored as in conlleval (seqeval's default
mode): exact span and type, micro-averaged precision, recall and F1, overall
and per type.

    .venv/Scripts/python eval_conll.py --data <folder> [--split test]

Reads <root>/fp32/model.onnx and <root>/stage/model_quantized.onnx (root:
out/ from a convert.py run by default, or an export of ml/train/export.py
with --root), with the tokenizer and labels in <root>/source/; writes
<root>/eval/conll2003-<split>.json and the word labels
(out/eval/conll2003-<split>-predictions.json, for cross-checks with seqeval).

Release gate (owner decision): on the test split, the int8 model's overall
entity F1 may be at most MAX_F1_DROP points below the fp32 export's; the
script exits with an error otherwise.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import onnxruntime as ort
from transformers import AutoTokenizer

HERE = Path(__file__).resolve().parent
OUT = HERE / "out"
TYPES = ["PER", "ORG", "LOC", "MISC"]
SPLIT_FILES = {"test": "test.txt", "valid": "valid.txt"}
# Largest accepted drop of overall entity F1 (in points) from fp32 to int8.
MAX_F1_DROP = 0.5

Sentence = tuple[list[str], list[str]]


def read_conll(path: Path) -> list[Sentence]:
    sentences: list[Sentence] = []
    words: list[str] = []
    tags: list[str] = []
    for line in path.read_text("utf-8").splitlines():
        if not line.strip():
            if words:
                sentences.append((words, tags))
            words, tags = [], []
            continue
        columns = line.split(" ")
        if columns[0] == "-DOCSTART-":
            continue
        words.append(columns[0])
        tags.append(columns[-1])
    if words:
        sentences.append((words, tags))
    return sentences


def split_tag(tag: str) -> tuple[str, str]:
    if tag == "O":
        return "O", ""
    prefix, _, kind = tag.partition("-")
    return prefix, kind


def chunk_end(prev: str, prev_type: str, tag: str, kind: str) -> bool:
    if prev in ("E", "S"):
        return True
    if prev == "B" and tag in ("B", "S", "O"):
        return True
    if prev == "I" and tag in ("B", "S", "O"):
        return True
    return prev != "O" and prev_type != kind


def chunk_start(prev: str, prev_type: str, tag: str, kind: str) -> bool:
    if tag in ("B", "S"):
        return True
    if prev in ("E", "S", "O") and tag in ("E", "I"):
        return True
    return tag != "O" and prev_type != kind


def entities(tags: list[str]) -> set[tuple[str, int, int]]:
    """conlleval chunks (type, first, last); IOB1 and IOB2 alike."""
    found: set[tuple[str, int, int]] = set()
    prev, prev_type, begin = "O", "", 0
    for i, tag in enumerate([*tags, "O"]):
        current, kind = split_tag(tag)
        if chunk_end(prev, prev_type, current, kind):
            found.add((prev_type, begin, i - 1))
        if chunk_start(prev, prev_type, current, kind):
            begin = i
        prev, prev_type = current, kind
    return found


def score(gold: list[list[str]], predicted: list[list[str]]) -> dict[str, dict[str, float]]:
    counts = {kind: [0, 0, 0] for kind in TYPES}  # correct, predicted, gold
    for g, p in zip(gold, predicted, strict=True):
        ge, pe = entities(g), entities(p)
        for kind, _, _ in ge:
            counts[kind][2] += 1
        for entity in pe:
            counts[entity[0]][1] += 1
            counts[entity[0]][0] += int(entity in ge)

    def prf(correct: int, pred: int, total: int) -> dict[str, float]:
        precision = correct / pred if pred else 0.0
        recall = correct / total if total else 0.0
        f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
        return {
            "precision": round(precision * 100, 2),
            "recall": round(recall * 100, 2),
            "f1": round(f1 * 100, 2),
            "support": total,
        }

    result = {kind: prf(*counts[kind]) for kind in TYPES}
    result["overall"] = prf(*(sum(c[i] for c in counts.values()) for i in range(3)))
    return result


def predict(
    session: ort.InferenceSession,
    tokenizer: AutoTokenizer,
    labels: dict[str, str],
    sentences: list[Sentence],
) -> list[list[str]]:
    predictions: list[list[str]] = []
    for words, _ in sentences:
        encoded = tokenizer(words, is_split_into_words=True)
        ids = encoded["input_ids"]
        if len(ids) > tokenizer.model_max_length:
            raise SystemExit("sentence longer than the model's input")
        input_ids = np.array([ids], dtype=np.int64)
        # BERT-shaped models (e.g. MiniLM) also take token_type_ids.
        feed = {
            "input_ids": input_ids,
            "attention_mask": np.ones_like(input_ids),
            "token_type_ids": np.zeros_like(input_ids),
        }
        names = {item.name for item in session.get_inputs()}
        (logits,) = session.run(["logits"], {k: v for k, v in feed.items() if k in names})
        best = logits[0].argmax(-1)
        tags = ["O"] * len(words)
        seen: set[int] = set()
        for position, word in enumerate(encoded.word_ids()):
            if word is None or word in seen:
                continue
            seen.add(word)
            tags[word] = labels[str(int(best[position]))]
        predictions.append(tags)
    return predictions


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", required=True, type=Path)
    parser.add_argument("--split", choices=sorted(SPLIT_FILES), default="test")
    parser.add_argument("--root", type=Path, default=OUT)
    args = parser.parse_args()
    source = args.root / "source"
    models = {"fp32": args.root / "fp32" / "model.onnx", "int8": args.root / "stage" / "model_quantized.onnx"}
    sentences = read_conll(args.data / SPLIT_FILES[args.split])
    gold = [tags for _, tags in sentences]
    tokenizer = AutoTokenizer.from_pretrained(source)
    labels = json.loads((source / "config.json").read_text("utf-8"))["id2label"]
    report: dict[str, object] = {
        "split": args.split,
        "sentences": len(sentences),
        "tokens": sum(len(words) for words, _ in sentences),
    }
    predicted: dict[str, list[list[str]]] = {}
    for name, path in models.items():
        session = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
        predicted[name] = predict(session, tokenizer, labels, sentences)
        report[name] = score(gold, predicted[name])
    same = sum(
        a == b
        for x, y in zip(predicted["fp32"], predicted["int8"], strict=True)
        for a, b in zip(x, y, strict=True)
    )
    report["word_label_agreement_fp32_int8"] = round(same / report["tokens"] * 100, 3)
    drop = round(report["fp32"]["overall"]["f1"] - report["int8"]["overall"]["f1"], 2)
    report["f1_drop"] = drop
    target = args.root / "eval"
    target.mkdir(parents=True, exist_ok=True)
    (target / f"conll2003-{args.split}.json").write_text(json.dumps(report, indent=2) + "\n", "utf-8")
    (target / f"conll2003-{args.split}-predictions.json").write_text(
        json.dumps({"gold": gold, **predicted}) + "\n", "utf-8"
    )
    print(json.dumps(report, indent=2))
    if args.split == "test" and drop > MAX_F1_DROP:
        raise SystemExit(f"int8 entity F1 is {drop} points below fp32 (limit {MAX_F1_DROP})")


if __name__ == "__main__":
    main()
