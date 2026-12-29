"""Exports a trained candidate to the int8 ONNX model the extension loads.

    ../convert/.venv/Scripts/python -I export.py <name> [--install <model id>]

Reads out/kaggle-output/<name>/ (the checkpoint train.py kept) and writes
out/export/<name>/ in ml/convert's layout, so ml/convert/eval_conll.py
--root measures it the same way as the interim model:
- source/  the checkpoint (config with labels, weights, tokenizer);
- fp32/    the ONNX export (Optimum, opset 14, checked against PyTorch);
- stage/   int8: MatMul weights per channel, embeddings uint8 (ml/convert's
           quantise, unchanged);
- release/ exactly the release files: model_quantized.onnx, config.json,
           tokenizer.json, tokenizer_config.json, special_tokens_map.json,
           LICENSE, NOTICE, MODEL_CARD.md (from ml/train/release/);
- manifest.json (sizes and SHA-256 of the release files).

With --install the release goes to extension/public/models/<id>/ in the
Transformers.js layout (onnx/model_quantized.onnx), for the evaluation
scripts and builds; npm run models:fetch replaces it from the GitHub release
once the release is published.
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

from convert import OPSET, quantise  # noqa: E402
from optimum.exporters.onnx import main_export  # noqa: E402

MODEL_FILES = ["config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json"]
DOC_FILES = ["LICENSE", "NOTICE", "MODEL_CARD.md"]
CHECKPOINT_FILES = MODEL_FILES + ["model.safetensors", "vocab.txt"]


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


# The class names transformers 4.x and Transformers.js know, by the model
# type in tokenizer.json. transformers 5.x may save a checkpoint's tokenizer
# as "TokenizersBackend" (a tokenizer built from tokenizer.json), which
# neither can load.
TOKENIZER_CLASSES = {"WordPiece": "BertTokenizer", "Unigram": "XLMRobertaTokenizer"}
WORDPIECE_DEFAULTS = {"do_lower_case": False, "strip_accents": None, "tokenize_chinese_chars": True}


def normalise_tokenizer_config(source: Path) -> None:
    config_path = source / "tokenizer_config.json"
    config = json.loads(config_path.read_text(encoding="utf-8"))
    kind = json.loads((source / "tokenizer.json").read_text(encoding="utf-8"))["model"]["type"]
    if kind not in TOKENIZER_CLASSES:
        raise SystemExit(f"tokenizer model {kind} is not supported")
    expected = TOKENIZER_CLASSES[kind]
    if config.get("tokenizer_class") not in (expected, expected + "Fast"):
        config["tokenizer_class"] = expected
        if kind == "WordPiece":
            for key, value in WORDPIECE_DEFAULTS.items():
                config.setdefault(key, value)
        config_path.write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8", newline="\n")
    normalise_truncation(source)


def normalise_truncation(source: Path) -> None:
    """Truncate at the model's positions, not the training length.

    Training saves its own max_length (256) as tokenizer.json's truncation.
    The extension's windows are up to 386 tokens and tokenizers apply that
    setting, so it is set back to the model's position count (512), as in
    the interim model's tokenizer.
    """
    positions = json.loads((source / "config.json").read_text(encoding="utf-8"))["max_position_embeddings"]
    path = source / "tokenizer.json"
    tokenizer = json.loads(path.read_text(encoding="utf-8"))
    truncation = tokenizer.get("truncation")
    if truncation is None or truncation.get("max_length") == positions:
        return
    truncation["max_length"] = positions
    path.write_text(json.dumps(tokenizer, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("name")
    parser.add_argument("--install", metavar="MODEL_ID")
    parser.add_argument("--docs", type=Path, default=HERE / "release")
    args = parser.parse_args(argv)
    checkpoint = HERE / "out" / "kaggle-output" / args.name
    root = HERE / "out" / "export" / args.name
    if root.exists():
        shutil.rmtree(root)
    source = root / "source"
    source.mkdir(parents=True)
    for name in CHECKPOINT_FILES:
        if (checkpoint / name).exists():
            shutil.copyfile(checkpoint / name, source / name)
    normalise_tokenizer_config(source)
    fp32 = root / "fp32"
    main_export(model_name_or_path=str(source), output=fp32, task="token-classification", opset=OPSET, device="cpu", do_validation=True)
    int8 = quantise(fp32 / "model.onnx", root / "stage")
    release = root / "release"
    release.mkdir()
    shutil.copyfile(int8, release / "model_quantized.onnx")
    for name in MODEL_FILES:
        shutil.copyfile(fp32 / name, release / name)
    for name in DOC_FILES:
        if (args.docs / name).exists():
            shutil.copyfile(args.docs / name, release / name)
    manifest = {p.name: {"size": p.stat().st_size, "sha256": sha256(p)} for p in sorted(release.iterdir())}
    (root / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")
    size = manifest["model_quantized.onnx"]["size"]
    print(f"{args.name}: int8 {size:,} bytes ({size / 1e6:.2f} MB), fp32 {(fp32 / 'model.onnx').stat().st_size / 1e6:.1f} MB")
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
