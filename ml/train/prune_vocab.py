"""Prunes the vocabulary of a multilingual cased WordPiece model
(distilbert-base-multilingual-cased) to the tokens PromptVeil's users need,
so the int8 model fits the 70 MB budget (NFR4).

Kept, in the base vocabulary's order (ids renumbered, embedding rows copied):
1. the special tokens [PAD], [UNK], [CLS], [SEP], [MASK];
2. every single-character token (word-initial and "##") of the scripts the
   extension's locales write, so any word of those scripts still splits
   into pieces instead of becoming [UNK]; Han and Hangul single characters
   only when the corpus or the word lists use them (both scripts have
   thousands);
3. the most frequent remaining tokens of the corpus, up to --size.

Corpus (counted with the base tokenizer): Tatoeba sentences from
fetch_corpus.py, the dataset's training and validation splits (never the
evaluation split), CoNLL-2003 train, and the extension's bundled word lists
(names, streets, places, legal forms) and common-word lists. The kept list is
deterministic for the same inputs.

Usage (ml/convert/.venv has the pinned packages):
    ../convert/.venv/Scripts/python -I prune_vocab.py --size 32000
Writes out/base/mdistilbert-pruned/ (model, tokenizer, vocab.txt,
prune.json with the counts and input checksums).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import unicodedata
from collections import Counter
from pathlib import Path

import torch
from transformers import AutoModel, BertTokenizerFast

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BASE_ID = "distilbert/distilbert-base-multilingual-cased"
BASE_REVISION = "45c032ab32cc946ad88a166f7cb282f58c753c2e"
SPECIALS = ("[PAD]", "[UNK]", "[CLS]", "[SEP]", "[MASK]")
# Scripts whose every single character is kept (by Unicode character name).
FULL_SCRIPTS = (
    "LATIN", "CYRILLIC", "GREEK", "ARABIC", "DEVANAGARI", "TAMIL", "THAI",
    "HIRAGANA", "KATAKANA", "KATAKANA-HIRAGANA",
)
# Scripts with thousands of single characters: kept only when used.
USED_ONLY_SCRIPTS = ("CJK", "HANGUL")


def script_of(token: str) -> str:
    body = token[2:] if token.startswith("##") and len(token) > 2 else token
    for ch in body:
        if ch.isalpha():
            return unicodedata.name(ch, "UNKNOWN").split()[0]
    return "OTHER"


def body_of(token: str) -> str:
    return token[2:] if token.startswith("##") and len(token) > 2 else token


def corpus_texts(conll: Path | None) -> tuple[list[str], dict[str, str]]:
    texts: list[str] = []
    digests: dict[str, str] = {}

    def add_file(path: Path, lines: list[str]) -> None:
        digests[str(path.relative_to(ROOT)).replace("\\", "/")] = hashlib.sha256(path.read_bytes()).hexdigest()
        texts.extend(lines)

    for path in sorted((HERE / "out" / "corpus").glob("*.txt")):
        add_file(path, path.read_text(encoding="utf-8").splitlines())
    for split in ("train", "validation"):
        path = ROOT / "eval" / "dataset" / "out" / f"{split}.jsonl"
        add_file(path, [json.loads(line)["text"] for line in path.read_text(encoding="utf-8").splitlines()])
    if conll is not None:
        path = conll / "train.txt"
        sentence: list[str] = []
        lines: list[str] = []
        for line in path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                if sentence:
                    lines.append(" ".join(sentence))
                sentence = []
                continue
            word = line.split(" ")[0]
            if word != "-DOCSTART-":
                sentence.append(word)
        if sentence:
            lines.append(" ".join(sentence))
        add_file(path, lines)

    def strings(value: object) -> list[str]:
        if isinstance(value, str):
            return value.split("|")
        if isinstance(value, list):
            return [s for item in value for s in strings(item)]
        if isinstance(value, dict):
            return [s for item in value.values() for s in strings(item)] + [k for k in value if isinstance(k, str)]
        return []

    for folder in ("data", "lists"):
        for path in sorted((ROOT / "extension" / "public" / folder).glob("*.json")):
            if path.name == "public-names.json":
                # Public figures are kept by name, never masked: not needed.
                continue
            add_file(path, strings(json.loads(path.read_text(encoding="utf-8"))))
    return texts, digests


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--size", type=int, default=32000)
    parser.add_argument("--conll", type=Path, default=ROOT / "ml" / "convert" / "out" / "conll2003")
    parser.add_argument("--out", type=Path, default=HERE / "out" / "base" / "mdistilbert-pruned")
    args = parser.parse_args(argv)

    tokenizer = BertTokenizerFast.from_pretrained(BASE_ID, revision=BASE_REVISION)
    vocab = tokenizer.convert_ids_to_tokens(list(range(tokenizer.vocab_size)))
    texts, digests = corpus_texts(args.conll if (args.conll / "train.txt").exists() else None)
    counts: Counter[int] = Counter()
    for start in range(0, len(texts), 2000):
        for ids in tokenizer(texts[start : start + 2000], add_special_tokens=False)["input_ids"]:
            counts.update(ids)

    keep: set[int] = {tokenizer.convert_tokens_to_ids(t) for t in SPECIALS}
    for index, token in enumerate(vocab):
        if len(body_of(token)) != 1:
            continue
        script = script_of(token)
        if script in FULL_SCRIPTS or script == "OTHER":
            # OTHER: digits, punctuation, symbols.
            if script != "OTHER" or not token.startswith("[unused"):
                keep.add(index)
        elif script in USED_ONLY_SCRIPTS and counts[index] > 0:
            keep.add(index)
    forced = len(keep)
    if forced > args.size:
        print(f"{forced} forced tokens exceed --size {args.size}", file=sys.stderr)
        return 1
    ranked = sorted((i for i in counts if i not in keep and not vocab[i].startswith("[unused")), key=lambda i: (-counts[i], i))
    keep.update(ranked[: args.size - len(keep)])
    kept = sorted(keep)
    total = sum(counts.values())
    covered = sum(counts[i] for i in kept)

    model = AutoModel.from_pretrained(BASE_ID, revision=BASE_REVISION)
    old = model.get_input_embeddings().weight.data
    embedding = torch.nn.Embedding(len(kept), old.shape[1], padding_idx=0)
    embedding.weight.data = old[torch.tensor(kept)].clone()
    model.set_input_embeddings(embedding)
    model.config.vocab_size = len(kept)
    model.config.pad_token_id = 0

    args.out.mkdir(parents=True, exist_ok=True)
    vocab_file = args.out / "vocab.txt"
    vocab_file.write_text("".join(vocab[i] + "\n" for i in kept), encoding="utf-8", newline="\n")
    pruned = BertTokenizerFast(
        vocab_file=str(vocab_file),
        do_lower_case=False,
        tokenize_chinese_chars=True,
        strip_accents=None,
        model_max_length=512,
    )
    pruned.save_pretrained(args.out)
    model.save_pretrained(args.out)
    report = {
        "base": {"id": BASE_ID, "revision": BASE_REVISION, "vocab": len(vocab)},
        "size": len(kept),
        "forcedSingleCharacters": forced - len(SPECIALS),
        "corpusTokens": total,
        "corpusCoverage": round(covered / total, 6) if total else 0,
        "corpusLines": len(texts),
        "scripts": dict(Counter(script_of(vocab[i]) for i in kept).most_common()),
        "inputs": digests,
        "vocabSha256": hashlib.sha256(vocab_file.read_bytes()).hexdigest(),
    }
    (args.out / "prune.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps({k: report[k] for k in ("size", "forcedSingleCharacters", "corpusTokens", "corpusCoverage", "scripts")}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
