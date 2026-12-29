"""Converts dslim/distilbert-NER (Apache-2.0) to an int8 ONNX model for the
extension: ONNX export with Optimum, dynamic int8 quantisation with ONNX
Runtime, a parity report of the int8 model against the fp32 export, and a
manifest of the release files (sizes and SHA-256). The accuracy gate for a
release is eval_conll.py (entity F1 on CoNLL-2003, int8 against fp32).

Export and quantisation only; nothing is trained. Run from this folder:

    python -m venv .venv
    .venv/Scripts/python -m pip install -r requirements.txt
    .venv/Scripts/python convert.py

Outputs go to out/ (not committed): out/release/ holds exactly the files of
the GitHub release, out/manifest.json their sizes and SHA-256.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import sys
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
from huggingface_hub import snapshot_download
from onnxruntime.quantization import QuantType, quantize_dynamic
from optimum.exporters.onnx import main_export
from transformers import AutoTokenizer

BASE_MODEL = "dslim/distilbert-NER"
# The base model's commit on the Hugging Face Hub (pinned for reproducibility).
BASE_REVISION = "dfa2838a127384aabb82ed7719e16dab84c42a2a"
# The opset the earlier, working q8 model used in ONNX Runtime Web.
OPSET = 14
# Parity report (see parity()): the extension masks spans scoring at least
# this (TR-N6); the report counts word labels fp32 is this sure of that int8
# changes.
CONFIDENCE_THRESHOLD = 0.6

HERE = Path(__file__).resolve().parent
OUT = HERE / "out"
SOURCE = OUT / "source"
FP32 = OUT / "fp32"
STAGE = OUT / "stage"
RELEASE = OUT / "release"
RELEASE_DOCS = HERE / "release"

# The files the extension loads (Transformers.js layout) plus the licence,
# notice and model card. Nothing else goes into the release.
MODEL_FILES = [
    "config.json",
    "tokenizer.json",
    "tokenizer_config.json",
    "special_tokens_map.json",
    "model_quantized.onnx",
]
DOC_FILES = ["LICENSE", "NOTICE", "MODEL_CARD.md"]


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def download() -> None:
    snapshot_download(
        BASE_MODEL,
        revision=BASE_REVISION,
        local_dir=SOURCE,
        allow_patterns=[
            "config.json",
            "model.safetensors",
            "special_tokens_map.json",
            "tokenizer.json",
            "tokenizer_config.json",
            "vocab.txt",
        ],
    )


def export() -> Path:
    main_export(
        model_name_or_path=str(SOURCE),
        output=FP32,
        task="token-classification",
        opset=OPSET,
        device="cpu",
        do_validation=True,
    )
    return FP32 / "model.onnx"


def quantise(fp32: Path, stage: Path = STAGE) -> Path:
    """Two passes, as the earlier model was built: MatMul weights as int8 per
    output channel, then the embedding tables (Gather) as uint8. Shared with
    ml/train/export.py, so every released model is quantised the same way."""
    stage.mkdir(parents=True, exist_ok=True)
    matmul = stage / "model_matmul_int8.onnx"
    final = stage / "model_quantized.onnx"
    quantize_dynamic(
        fp32,
        matmul,
        op_types_to_quantize=["MatMul"],
        per_channel=True,
        reduce_range=False,
        weight_type=QuantType.QInt8,
        extra_options={"MatMulConstBOnly": True},
    )
    quantize_dynamic(
        matmul,
        final,
        op_types_to_quantize=["Gather"],
        per_channel=False,
        reduce_range=False,
        weight_type=QuantType.QUInt8,
    )
    onnx.checker.check_model(str(final))
    return final


def run(session: ort.InferenceSession, ids: list[int]) -> np.ndarray:
    input_ids = np.array([ids], dtype=np.int64)
    feeds = {"input_ids": input_ids, "attention_mask": np.ones_like(input_ids)}
    (logits,) = session.run(["logits"], feeds)
    return logits[0]


def softmax(logits: np.ndarray) -> np.ndarray:
    shifted = np.exp(logits - logits.max(-1, keepdims=True))
    return shifted / shifted.sum(-1, keepdims=True)


def parity(fp32: Path, int8: Path) -> dict[str, object]:
    """int8 against fp32 on the parity texts (fictional sentences).

    A quick report, not the release gate: label agreement per token and per
    word (its first piece, which decides the word's label in the extension),
    and the words whose fp32 label scores at least the masking threshold but
    whose int8 label differs. Thirteen sentences are too few to accept or
    reject a model; eval_conll.py measures entity F1 on CoNLL-2003 for that.
    """
    texts = json.loads((HERE / "parity_texts.json").read_text("utf-8"))
    tokenizer = AutoTokenizer.from_pretrained(SOURCE)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    a = ort.InferenceSession(str(fp32), options, providers=["CPUExecutionProvider"])
    b = ort.InferenceSession(str(int8), options, providers=["CPUExecutionProvider"])
    labels = json.loads((SOURCE / "config.json").read_text("utf-8"))["id2label"]
    same = total = words = word_same = confident_changed = 0
    entities = {"fp32": 0, "int8": 0}
    max_diff = 0.0
    for text in texts:
        ids = tokenizer(text)["input_ids"]
        pieces = tokenizer.convert_ids_to_tokens(ids)
        pa, pb = softmax(run(a, ids)), softmax(run(b, ids))
        la, lb = pa.argmax(-1), pb.argmax(-1)
        same += int((la == lb).sum())
        total += len(ids)
        max_diff = max(max_diff, float(np.abs(pa - pb).max()))
        for i, piece in enumerate(pieces):
            if piece in ("[CLS]", "[SEP]") or piece.startswith("##"):
                continue
            words += 1
            word_same += int(la[i] == lb[i])
            if la[i] != lb[i] and pa[i].max() >= CONFIDENCE_THRESHOLD:
                confident_changed += 1
            entities["fp32"] += int(labels[str(la[i])].startswith("B-"))
            entities["int8"] += int(labels[str(lb[i])].startswith("B-"))
    agreement = same / total
    return {
        "texts": len(texts),
        "tokens": total,
        "token_label_agreement": round(agreement, 5),
        "words": words,
        "word_label_agreement": round(word_same / words, 5),
        "confident_word_changes": confident_changed,
        "entity_starts": entities,
        "max_probability_difference": round(max_diff, 4),
    }


def assemble(int8: Path) -> dict[str, object]:
    if RELEASE.exists():
        shutil.rmtree(RELEASE)
    RELEASE.mkdir(parents=True)
    for name in MODEL_FILES:
        source = int8 if name == "model_quantized.onnx" else FP32 / name
        shutil.copyfile(source, RELEASE / name)
    for name in DOC_FILES:
        shutil.copyfile(RELEASE_DOCS / name, RELEASE / name)
    files = sorted(p.name for p in RELEASE.iterdir())
    expected = sorted(MODEL_FILES + DOC_FILES)
    if files != expected:
        raise SystemExit(f"release folder holds {files}, expected {expected}")
    return {
        name: {"size": (RELEASE / name).stat().st_size, "sha256": sha256(RELEASE / name)}
        for name in files
    }


def main() -> None:
    download()
    fp32 = export()
    int8 = quantise(fp32)
    check = parity(fp32, int8)
    print(json.dumps({"parity": check}, indent=2))
    manifest = {
        "base_model": BASE_MODEL,
        "base_revision": BASE_REVISION,
        "opset": OPSET,
        "python": sys.version.split()[0],
        "versions": {
            "onnx": onnx.__version__,
            "onnxruntime": ort.__version__,
        },
        "parity": check,
        "files": assemble(int8),
    }
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", "utf-8")
    print(json.dumps(manifest["files"], indent=2))


if __name__ == "__main__":
    main()
