"""Converts sentence-transformers/all-MiniLM-L6-v2 (Apache-2.0) to the int8
ONNX sentence-embedding model the extension uses for concept masking
(FB-1.4): ONNX export with Optimum (feature extraction, opset 14), dynamic
int8 quantisation with ml/convert's quantise (unchanged), a parity report
of the int8 model against the fp32 export, and the release folder.

Export and quantisation only; nothing is trained. Run from this folder with
ml/convert's environment (the pinned packages):

    ../convert/.venv/Scripts/python -I convert.py [--install <model id>]

Writes out/ (not committed):
- source/   the pinned snapshot (config, weights, tokenizer);
- fp32/     the ONNX export (checked against PyTorch by Optimum);
- stage/    int8;
- release/  exactly the release files: model_quantized.onnx, config.json,
            tokenizer.json, tokenizer_config.json, special_tokens_map.json,
            LICENSE, NOTICE, MODEL_CARD.md (from release/);
- manifest.json (sizes and SHA-256 of the release files) and parity.json.

With --install the release goes to extension/public/models/<id>/ in the
Transformers.js layout (onnx/model_quantized.onnx).

Embedding: mean of the last hidden states over the real tokens, then L2
normalised (the model's own pooling, modules.json / 1_Pooling).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / "ml" / "convert"))

import numpy as np  # noqa: E402
import onnxruntime as ort  # noqa: E402
from convert import OPSET, quantise  # noqa: E402
from huggingface_hub import snapshot_download  # noqa: E402
from optimum.exporters.onnx import main_export  # noqa: E402
from transformers import AutoTokenizer  # noqa: E402

BASE_MODEL = "sentence-transformers/all-MiniLM-L6-v2"
# The base model's commit on the Hugging Face Hub (pinned for reproducibility).
BASE_REVISION = "1110a243fdf4706b3f48f1d95db1a4f5529b4d41"
SNAPSHOT_FILES = [
    "config.json",
    "model.safetensors",
    "tokenizer.json",
    "tokenizer_config.json",
    "special_tokens_map.json",
    "vocab.txt",
    "modules.json",
    "1_Pooling/config.json",
]
MODEL_FILES = ["config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json"]
DOC_FILES = ["LICENSE", "NOTICE", "MODEL_CARD.md"]
# Parity: every sentence's int8 embedding must stay this close (cosine) to
# its fp32 one, and the two models must rank sentence pairs alike.
MIN_COSINE = 0.97

PARITY_SENTENCES = [
    "My therapist says the new medication is helping with my anxiety.",
    "I have a follow-up appointment about the lump next Tuesday.",
    "Can you help me write a cover letter for a marketing job?",
    "The quarterly sales figures for the northern region are ready.",
    "We are planning to restructure the support team before the merger.",
    "Please summarise this article about solar panels.",
    "My divorce hearing was moved to next month.",
    "Translate this paragraph into French for the newsletter.",
    "Our lawyer thinks the custody case will settle out of court.",
    "What is a good recipe for vegetable soup?",
    "The board has not announced the acquisition yet, so keep it quiet.",
    "How do I reset the router in the office?",
]


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def embed(session: ort.InferenceSession, tokenizer: AutoTokenizer, texts: list[str]) -> np.ndarray:
    encoded = tokenizer(texts, padding=True, truncation=True, max_length=256, return_tensors="np")
    names = {i.name for i in session.get_inputs()}
    feed = {k: v.astype(np.int64) for k, v in encoded.items() if k in names}
    hidden = session.run(None, feed)[0]
    mask = encoded["attention_mask"][..., None].astype(np.float32)
    pooled = (hidden * mask).sum(axis=1) / np.clip(mask.sum(axis=1), 1e-9, None)
    return pooled / np.linalg.norm(pooled, axis=1, keepdims=True)


def parity(fp32: Path, int8: Path, tokenizer_dir: Path) -> dict[str, float]:
    tokenizer = AutoTokenizer.from_pretrained(str(tokenizer_dir))
    a = embed(ort.InferenceSession(str(fp32), providers=["CPUExecutionProvider"]), tokenizer, PARITY_SENTENCES)
    b = embed(ort.InferenceSession(str(int8), providers=["CPUExecutionProvider"]), tokenizer, PARITY_SENTENCES)
    cosine = (a * b).sum(axis=1)
    sim_a = a @ a.T
    sim_b = b @ b.T
    upper = np.triu_indices(len(PARITY_SENTENCES), k=1)
    pairs_a = sim_a[upper]
    pairs_b = sim_b[upper]
    ranks_a = pairs_a.argsort().argsort()
    ranks_b = pairs_b.argsort().argsort()
    spearman = float(np.corrcoef(ranks_a, ranks_b)[0, 1])
    return {
        "minCosine": round(float(cosine.min()), 5),
        "meanCosine": round(float(cosine.mean()), 5),
        "maxPairDifference": round(float(np.abs(pairs_a - pairs_b).max()), 5),
        "pairRankCorrelation": round(spearman, 5),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--install", metavar="MODEL_ID")
    args = parser.parse_args(argv)
    root = HERE / "out"
    if root.exists():
        shutil.rmtree(root)
    source = root / "source"
    snapshot_download(BASE_MODEL, revision=BASE_REVISION, local_dir=str(source), allow_patterns=SNAPSHOT_FILES)
    fp32 = root / "fp32"
    main_export(model_name_or_path=str(source), output=fp32, task="feature-extraction", opset=OPSET, device="cpu", do_validation=True)
    int8 = quantise(fp32 / "model.onnx", root / "stage")
    report = parity(fp32 / "model.onnx", int8, source)
    (root / "parity.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8", newline="\n")
    print("parity", report)
    if report["minCosine"] < MIN_COSINE:
        raise SystemExit(f"int8 embeddings drift from fp32 (min cosine {report['minCosine']} < {MIN_COSINE})")
    release = root / "release"
    release.mkdir()
    shutil.copyfile(int8, release / "model_quantized.onnx")
    for name in MODEL_FILES:
        shutil.copyfile(fp32 / name, release / name)
    for name in DOC_FILES:
        shutil.copyfile(HERE / "release" / name, release / name)
    manifest = {p.name: {"size": p.stat().st_size, "sha256": sha256(p)} for p in sorted(release.iterdir())}
    (root / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")
    size = manifest["model_quantized.onnx"]["size"]
    print(f"int8 {size:,} bytes ({size / 1e6:.2f} MB), fp32 {(fp32 / 'model.onnx').stat().st_size / 1e6:.1f} MB")
    if args.install:
        target = ROOT / "extension" / "public" / "models" / args.install
        if target.exists():
            shutil.rmtree(target)
        (target / "onnx").mkdir(parents=True)
        for path in release.iterdir():
            destination = target / "onnx" / path.name if path.name == "model_quantized.onnx" else target / path.name
            shutil.copyfile(path, destination)
        print(f"installed as {target}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
