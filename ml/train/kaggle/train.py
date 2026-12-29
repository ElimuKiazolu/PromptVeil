"""Fine-tunes the NER candidates on a Kaggle GPU (P12).

Runs as a Kaggle script kernel (push.py pushes it with the private dataset
attached). Inputs:
- the private dataset: train.jsonl and validation.jsonl from
  eval/dataset/generate.py (never the evaluation split), and the pruned
  vocabulary (vocab.txt) from prune_vocab.py;
- base models from the Hugging Face Hub at pinned revisions;
- CoNLL-2003 (train, valid) from the shared task copy, checked against its
  pinned SHA-256 (research use; never written to the outputs).

Labels are the interim model's (O, B-/I- PER, ORG, LOC, MISC), so the
extension's label handling stays the same. From the generated prompts:
PERSON → PER, ORG → ORG; ADDRESS spans and unlabelled places are ignored
(label -100: the model is neither taught that a street is a place nor that
a city is not one; LOC comes from CoNLL); rule-type values (emails, IDs…)
are O. Only a word's first piece is labelled, as the extension decodes.

Each candidate trains on both sets and keeps the epoch with the best
validation entity F1 (PER and ORG, exact span, word level: the generated
validation split and CoNLL valid averaged). Outputs per candidate in
/kaggle/working/<name>/: the model (safetensors), tokenizer, config and
metrics.json; plus /kaggle/working/run.json (versions, GPU, times).

Usage on Kaggle: python train.py [--only name,name] [--epochs N]
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import random
import sys
import time
import urllib.request
import zipfile
from pathlib import Path

import numpy as np
import torch
from torch.utils.data import DataLoader
from transformers import (
    AutoConfig,
    AutoModelForTokenClassification,
    BertTokenizerFast,
    DataCollatorForTokenClassification,
    PreTrainedTokenizerFast,
    XLMRobertaTokenizerFast,
    get_linear_schedule_with_warmup,
)

LABELS = ["O", "B-PER", "I-PER", "B-ORG", "I-ORG", "B-LOC", "I-LOC", "B-MISC", "I-MISC"]
LABEL_ID = {label: i for i, label in enumerate(LABELS)}
IGNORE = -100
MAX_LENGTH = 256
SEED = 20261228
# How address and place words are labelled: "loc" (as CoNLL-2003 does: words
# of an address or a place are LOC, words with digits O) or "ignore" (left
# out of the loss, the first run). Set by --address-labels.
ADDRESS_LABELS = "loc"
CONLL_URL = "https://data.deepai.org/conll2003.zip"
CONLL_SHA256 = "96a104d174ddae7558bab603f19382c5fe02ff1da5c077a7f3ce2ced1578a2c3"
# PV_INPUT / PV_WORKING / PV_CONLL: a local smoke test outside Kaggle.
WORKING = Path(os.environ.get("PV_WORKING", "/kaggle/working"))

CANDIDATES = {
    # English baseline: the interim model's own base, trained further.
    "distilbert-ner": {
        "base": "dslim/distilbert-NER",
        "revision": "dfa2838a127384aabb82ed7719e16dab84c42a2a",
        "tokenizer": "bert",
        "lr": 3e-5,
    },
    # Multilingual DistilBERT, vocabulary pruned to fit 70 MB in int8.
    "mdistilbert-pruned": {
        "base": "distilbert/distilbert-base-multilingual-cased",
        "revision": "45c032ab32cc946ad88a166f7cb282f58c753c2e",
        "tokenizer": "bert-pruned",
        "lr": 5e-5,
    },
    # Multilingual MiniLM (XLM-R SentencePiece vocabulary, unpruned: measured
    # for accuracy; pruning changes its size, not what it learns).
    "minilm-multilingual": {
        "base": "microsoft/Multilingual-MiniLM-L12-H384",
        "revision": "6e8c1ec6b4ec4e3fc6eb7d2cd834fcd582b61daf",
        "tokenizer": "xlmr",
        "lr": 8e-5,
    },
}


def log(message: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {message}", flush=True)


def input_dir() -> Path:
    if os.environ.get("PV_INPUT"):
        return Path(os.environ["PV_INPUT"])
    # A private dataset is mounted under /kaggle/input/<slug>/ (or under
    # /kaggle/input/datasets/<owner>/<slug>/ on newer images).
    for path in Path("/kaggle/input").rglob("train.jsonl"):
        return path.parent
    raise FileNotFoundError("train.jsonl not found under /kaggle/input")


# ------------------------------------------------------------------ data


def read_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def conll() -> dict[str, list[tuple[list[str], list[str]]]]:
    if os.environ.get("PV_CONLL"):
        data = Path(os.environ["PV_CONLL"]).read_bytes()
    else:
        request = urllib.request.Request(CONLL_URL, headers={"User-Agent": "eval-fetch"})
        with urllib.request.urlopen(request, timeout=300) as response:
            data = response.read()
    digest = hashlib.sha256(data).hexdigest()
    if digest != CONLL_SHA256:
        raise RuntimeError(f"CoNLL-2003 checksum {digest} differs from the pinned one")
    out: dict[str, list[tuple[list[str], list[str]]]] = {}
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        for split in ("train", "valid"):
            sentences: list[tuple[list[str], list[str]]] = []
            words: list[str] = []
            tags: list[str] = []
            for line in archive.read(f"{split}.txt").decode("utf-8").splitlines():
                if not line.strip():
                    if words:
                        sentences.append((words, iob2(tags)))
                    words, tags = [], []
                    continue
                columns = line.split(" ")
                if columns[0] == "-DOCSTART-":
                    continue
                words.append(columns[0])
                tags.append(columns[-1])
            if words:
                sentences.append((words, iob2(tags)))
            out[split] = sentences
    return out


def iob2(tags: list[str]) -> list[str]:
    fixed: list[str] = []
    previous = "O"
    for tag in tags:
        if tag.startswith("I-") and (previous == "O" or previous[2:] != tag[2:]):
            tag = "B-" + tag[2:]
        fixed.append(tag)
        previous = tag
    return fixed


def encode_prompt(tokenizer, record: dict) -> dict:
    """Labels from character spans: each word (the tokenizer's pre-split
    word) takes the label of the span its first character is in. Address and
    place words are LOC (digits O) or left out, as ADDRESS_LABELS says."""
    text = record["text"]
    encoded = tokenizer(text, truncation=True, max_length=MAX_LENGTH, return_offsets_mapping=True)
    entities = [(s["start"], s["end"], "PER" if s["label"] == "PERSON" else "ORG") for s in record["spans"] if s["label"] in ("PERSON", "ORG")]
    locations = [(s["start"], s["end"]) for s in record["spans"] if s["label"] == "ADDRESS"] + [(p["start"], p["end"]) for p in record.get("places", [])]
    word_ids = encoded.word_ids()
    offsets = encoded["offset_mapping"]
    # Character extent of each word (first piece start, last piece end).
    extents: dict[int, list[int]] = {}
    for index, word in enumerate(word_ids):
        if word is None:
            continue
        start, end = offsets[index]
        if word not in extents:
            extents[word] = [start, end]
        else:
            extents[word][1] = end
    labels: list[int] = []
    seen: set[int] = set()
    open_location: tuple[int, int] | None = None
    for index, word in enumerate(word_ids):
        if word is None or word in seen:
            labels.append(IGNORE)
            continue
        seen.add(word)
        start, end = extents[word]
        # SentencePiece pieces may start with the space they replace.
        while start < end and text[start].isspace():
            start += 1
        location = next(((a, b) for a, b in locations if a < end and start < b), None)
        if location is not None:
            if ADDRESS_LABELS == "ignore":
                labels.append(IGNORE)
            elif any(ch.isdigit() for ch in text[start:end]) or not any(ch.isalpha() for ch in text[start:end]):
                labels.append(LABEL_ID["O"])
                open_location = None
            else:
                labels.append(LABEL_ID["I-LOC" if open_location == location else "B-LOC"])
                open_location = location
            continue
        open_location = None
        label = "O"
        for a, b, kind in entities:
            if a <= start < b:
                label = ("B-" if start == a else "I-") + kind
                break
        labels.append(LABEL_ID[label])
    return {"input_ids": encoded["input_ids"], "attention_mask": encoded["attention_mask"], "labels": labels}


def encode_words(tokenizer, words: list[str], tags: list[str]) -> dict:
    encoded = tokenizer(words, is_split_into_words=True, truncation=True, max_length=MAX_LENGTH)
    labels: list[int] = []
    seen: set[int] = set()
    for word in encoded.word_ids():
        if word is None or word in seen:
            labels.append(IGNORE)
            continue
        seen.add(word)
        labels.append(LABEL_ID[tags[word]])
    return {"input_ids": encoded["input_ids"], "attention_mask": encoded["attention_mask"], "labels": labels}


# --------------------------------------------------------------- metrics


def entities(labels: list[str]) -> set[tuple[int, int, str]]:
    """PER and ORG chunks of a word-level label list (lenient I- start)."""
    found: set[tuple[int, int, str]] = set()
    start, kind = None, None
    for i, label in enumerate(labels + ["O"]):
        prefix, _, entity = label.partition("-")
        if start is not None and (label == "O" or prefix == "B" or entity != kind):
            if kind in ("PER", "ORG"):
                found.add((start, i, kind))
            start, kind = None, None
        if label != "O" and start is None:
            start, kind = i, entity
    return found


def f1(gold: list[list[str]], pred: list[list[str]]) -> dict:
    tp = fp = fn = 0
    for g, p in zip(gold, pred):
        ge, pe = entities(g), entities(p)
        tp += len(ge & pe)
        fp += len(pe - ge)
        fn += len(ge - pe)
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    score = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {"precision": round(precision, 4), "recall": round(recall, 4), "f1": round(score, 4), "gold": tp + fn}


@torch.no_grad()
def evaluate(model, loader, device) -> dict:
    model.eval()
    gold: list[list[str]] = []
    pred: list[list[str]] = []
    for batch in loader:
        batch = {k: v.to(device) for k, v in batch.items()}
        with torch.autocast("cuda", dtype=torch.float16, enabled=device.type == "cuda"):
            logits = model(input_ids=batch["input_ids"], attention_mask=batch["attention_mask"]).logits
        predicted = logits.argmax(-1).cpu().numpy()
        labels = batch["labels"].cpu().numpy()
        for row_labels, row_pred in zip(labels, predicted):
            keep = row_labels != IGNORE
            gold.append([LABELS[i] for i in row_labels[keep]])
            pred.append([LABELS[i] for i in row_pred[keep]])
    model.train()
    return f1(gold, pred)


# --------------------------------------------------------------- models


def load(name: str, spec: dict, data: Path):
    if spec["tokenizer"] == "bert":
        tokenizer = BertTokenizerFast.from_pretrained(spec["base"], revision=spec["revision"])
        model = AutoModelForTokenClassification.from_pretrained(spec["base"], revision=spec["revision"])
        if [model.config.id2label[i] for i in range(len(LABELS))] != LABELS:
            raise RuntimeError("base labels differ from the interim model's")
        check_tokenizer(name, tokenizer, model)
        return tokenizer, model
    if spec["tokenizer"] == "bert-pruned":
        vocab = data / "mdistilbert-pruned" / "vocab.txt"
        # The tokenizer prune_vocab.py wrote (tokenizer.json). Building one from
        # vocab.txt alone gave a 5-token vocabulary under transformers 5.x
        # (every word [UNK]); check_tokenizer stops such a run.
        loaded = PreTrainedTokenizerFast(tokenizer_file=str(data / "mdistilbert-pruned" / "tokenizer.json"))
        # A BERT tokenizer around it, so the checkpoint saves as BertTokenizer.
        tokenizer = BertTokenizerFast(tokenizer_object=loaded.backend_tokenizer, do_lower_case=False, tokenize_chinese_chars=True, strip_accents=None, unk_token="[UNK]", pad_token="[PAD]", cls_token="[CLS]", sep_token="[SEP]", mask_token="[MASK]", model_max_length=512)
        base_tokenizer = BertTokenizerFast.from_pretrained(spec["base"], revision=spec["revision"])
        kept = base_tokenizer.convert_tokens_to_ids(vocab.read_text(encoding="utf-8").splitlines())
        if any(i == base_tokenizer.unk_token_id for i, t in zip(kept, vocab.read_text(encoding="utf-8").splitlines()) if t != "[UNK]"):
            raise RuntimeError("pruned vocabulary has tokens the base does not")
        config = AutoConfig.from_pretrained(spec["base"], revision=spec["revision"], num_labels=len(LABELS), id2label=dict(enumerate(LABELS)), label2id=LABEL_ID)
        model = AutoModelForTokenClassification.from_pretrained(spec["base"], revision=spec["revision"], config=config)
        old = model.get_input_embeddings().weight.data
        embedding = torch.nn.Embedding(len(kept), old.shape[1], padding_idx=0)
        embedding.weight.data = old[torch.tensor(kept)].clone()
        model.set_input_embeddings(embedding)
        model.config.vocab_size = len(kept)
        model.config.pad_token_id = 0
        if tokenizer.convert_tokens_to_ids(vocab.read_text(encoding="utf-8").splitlines()) != list(range(len(kept))):
            raise RuntimeError("pruned tokenizer ids differ from vocab.txt order")
        check_tokenizer(name, tokenizer, model)
        return tokenizer, model
    tokenizer = XLMRobertaTokenizerFast.from_pretrained("FacebookAI/xlm-roberta-base", revision="e73636d4f797dec63c3081bb6ed5c7b0bb3f2089")
    config = AutoConfig.from_pretrained(spec["base"], revision=spec["revision"], num_labels=len(LABELS), id2label=dict(enumerate(LABELS)), label2id=LABEL_ID)
    model = AutoModelForTokenClassification.from_pretrained(spec["base"], revision=spec["revision"], config=config)
    check_tokenizer(name, tokenizer, model)
    return tokenizer, model


CHECK_TEXT = "Please send the report to Priya Venkataraman at Corvane Logistics before Friday."


def check_tokenizer(name: str, tokenizer, model) -> None:
    """Stops a run whose tokenizer does not fit its model: ids beyond the
    embedding, a tiny vocabulary or ordinary text read as [UNK]."""
    rows = model.get_input_embeddings().weight.shape[0]
    size = len(tokenizer)
    if size < 1000 or size > rows:
        raise RuntimeError(f"{name}: tokenizer has {size} tokens, embedding {rows}")
    ids = tokenizer(CHECK_TEXT)["input_ids"]
    unknown = sum(1 for i in ids if i == tokenizer.unk_token_id)
    if unknown:
        raise RuntimeError(f"{name}: {unknown} of {len(ids)} pieces of the check sentence are unknown")
    log(f"{name}: tokenizer {size} tokens, check sentence {len(ids)} pieces")


def train_one(name: str, spec: dict, data: Path, corpora: dict, epochs: int, batch_size: int) -> dict:
    started = time.time()
    random.seed(SEED)
    np.random.seed(SEED)
    torch.manual_seed(SEED)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    tokenizer, model = load(name, spec, data)
    model.to(device)
    log(f"{name}: {sum(p.numel() for p in model.parameters()) / 1e6:.1f}M parameters, vocab {model.config.vocab_size}")

    train = [encode_prompt(tokenizer, r) for r in corpora["train"]] + [encode_words(tokenizer, w, t) for w, t in corpora["conll"]["train"]]
    valid_prompts = [encode_prompt(tokenizer, r) for r in corpora["validation"]]
    valid_conll = [encode_words(tokenizer, w, t) for w, t in corpora["conll"]["valid"]]
    collator = DataCollatorForTokenClassification(tokenizer, pad_to_multiple_of=8)
    generator = torch.Generator().manual_seed(SEED)
    loader = DataLoader(train, batch_size=batch_size, shuffle=True, collate_fn=collator, generator=generator)
    loaders = {
        "prompts": DataLoader(valid_prompts, batch_size=64, collate_fn=collator),
        "conll": DataLoader(valid_conll, batch_size=64, collate_fn=collator),
    }
    optimizer = torch.optim.AdamW(model.parameters(), lr=spec["lr"], weight_decay=0.01)
    steps = epochs * len(loader)
    scheduler = get_linear_schedule_with_warmup(optimizer, int(0.06 * steps), steps)
    scaler = torch.amp.GradScaler("cuda", enabled=device.type == "cuda")
    history = []
    best = -1.0
    out = WORKING / name
    model.train()
    for epoch in range(1, epochs + 1):
        total = 0.0
        for step, batch in enumerate(loader, 1):
            batch = {k: v.to(device) for k, v in batch.items()}
            with torch.autocast("cuda", dtype=torch.float16, enabled=device.type == "cuda"):
                loss = model(**batch).loss
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            scaler.step(optimizer)
            scaler.update()
            optimizer.zero_grad(set_to_none=True)
            scheduler.step()
            total += loss.item()
            if step % 500 == 0:
                log(f"{name} epoch {epoch} step {step}/{len(loader)} loss {total / step:.4f}")
        scores = {key: evaluate(model, l, device) for key, l in loaders.items()}
        selection = (scores["prompts"]["f1"] + scores["conll"]["f1"]) / 2
        history.append({"epoch": epoch, "loss": round(total / len(loader), 5), "validation": scores, "selection": round(selection, 4)})
        log(f"{name} epoch {epoch}: {json.dumps(history[-1])}")
        if selection > best:
            best = selection
            model.save_pretrained(out, safe_serialization=True)
            tokenizer.save_pretrained(out)
    metrics = {"name": name, "base": spec["base"], "revision": spec["revision"], "lr": spec["lr"], "epochs": epochs, "batchSize": batch_size, "maxLength": MAX_LENGTH, "addressLabels": ADDRESS_LABELS, "seed": SEED, "trainExamples": len(train), "history": history, "bestSelection": best, "seconds": round(time.time() - started, 1)}
    (out / "metrics.json").write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8")
    del model
    torch.cuda.empty_cache()
    return metrics


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", default=",".join(CANDIDATES))
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--address-labels", choices=["loc", "ignore"], default="loc")
    parser.add_argument("--limit", type=int, default=0, help="smoke test: this many examples per set")
    args = parser.parse_args()
    global ADDRESS_LABELS
    ADDRESS_LABELS = args.address_labels
    started = time.time()
    data = input_dir()
    corpora = {"train": read_jsonl(data / "train.jsonl"), "validation": read_jsonl(data / "validation.jsonl"), "conll": conll()}
    if any(r["split"] != "train" for r in corpora["train"]) or any(r["split"] != "validation" for r in corpora["validation"]):
        raise RuntimeError("a split file holds records of another split")
    if args.limit:
        corpora["train"] = corpora["train"][: args.limit]
        corpora["validation"] = corpora["validation"][: args.limit]
        corpora["conll"] = {k: v[: args.limit] for k, v in corpora["conll"].items()}
    log(f"data: {len(corpora['train'])} prompts, {len(corpora['conll']['train'])} CoNLL sentences; validation {len(corpora['validation'])} + {len(corpora['conll']['valid'])}")
    gpu = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "none (CPU)"
    results = []
    for name in args.only.split(","):
        results.append(train_one(name, CANDIDATES[name], data, corpora, args.epochs, args.batch_size))
    run = {
        "gpu": gpu,
        "seconds": round(time.time() - started, 1),
        "python": sys.version.split()[0],
        "torch": torch.__version__,
        "transformers": __import__("transformers").__version__,
        "candidates": [{"name": r["name"], "bestSelection": r["bestSelection"], "seconds": r["seconds"]} for r in results],
    }
    (WORKING / "run.json").write_text(json.dumps(run, indent=2) + "\n", encoding="utf-8")
    log(json.dumps(run))
    return 0


if __name__ == "__main__":
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    sys.exit(main())
