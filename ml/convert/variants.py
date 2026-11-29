"""Compares int8 quantisation variants with the fp32 export on the parity
texts (token-label agreement, entity starts, size). Uses out/fp32 from
convert.py; writes candidates to out/variants/. Exploration only: the chosen
settings are then fixed in convert.py.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import onnxruntime as ort
from onnxruntime.quantization import QuantType, quantize_dynamic
from transformers import AutoTokenizer

HERE = Path(__file__).resolve().parent
FP32 = HERE / "out" / "fp32" / "model.onnx"
SLIM = HERE / "out" / "variants" / "fp32_slim.onnx"
OUT = HERE / "out" / "variants"
REFERENCE = HERE.parent.parent / "extension/public/models/onnx-community/distilbert-NER-ONNX/onnx/model_quantized.onnx"


def session(path: Path) -> ort.InferenceSession:
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    return ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])


def labels_of(s: ort.InferenceSession, ids: list[int]) -> np.ndarray:
    x = np.array([ids], dtype=np.int64)
    (logits,) = s.run(["logits"], {"input_ids": x, "attention_mask": np.ones_like(x)})
    return logits[0].argmax(-1)


def compare(path: Path, base: ort.InferenceSession, tok, texts, id2label) -> dict[str, object]:
    s = session(path)
    same = total = starts = 0
    for text in texts:
        ids = tok(text)["input_ids"]
        a, b = labels_of(base, ids), labels_of(s, ids)
        same += int((a == b).sum())
        total += len(ids)
        starts += sum(1 for i in b if id2label[str(i)].startswith("B-"))
    return {"agreement": round(same / total, 5), "differing": total - same, "entity_starts": starts, "mb": round(path.stat().st_size / 2**20, 1)}


def build(name: str, matmul: dict, gather: dict | None) -> Path:
    OUT.mkdir(parents=True, exist_ok=True)
    first = OUT / f"{name}.matmul.onnx"
    final = OUT / f"{name}.onnx"
    quantize_dynamic(FP32, first, op_types_to_quantize=["MatMul"], extra_options={"MatMulConstBOnly": True}, **matmul)
    if gather is None:
        first.replace(final)
    else:
        quantize_dynamic(first, final, op_types_to_quantize=["Gather"], **gather)
    return final


def main() -> None:
    texts = json.loads((HERE / "parity_texts.json").read_text("utf-8"))
    tok = AutoTokenizer.from_pretrained(HERE / "out" / "source")
    id2label = json.loads((HERE / "out" / "source" / "config.json").read_text("utf-8"))["id2label"]
    base = session(FP32)
    s8 = dict(weight_type=QuantType.QInt8, per_channel=True, reduce_range=False)
    u8 = dict(weight_type=QuantType.QUInt8, per_channel=False, reduce_range=False)
    head = ["/classifier/MatMul"]
    variants = {
        "s8pc_u8emb": (s8, u8),
        "s8pc_u8emb_fp32head": ({**s8, "nodes_to_exclude": head}, u8),
        "u8_u8emb": (dict(weight_type=QuantType.QUInt8, per_channel=False, reduce_range=False), u8),
        "s8pc_rr_u8emb": ({**s8, "reduce_range": True}, u8),
        "s8pc_fp32emb": (s8, None),
    }
    results = {"fp32": {"mb": round(FP32.stat().st_size / 2**20, 1)}}
    for name, (matmul, gather) in variants.items():
        results[name] = compare(build(name, matmul, gather), base, tok, texts, id2label)
    if REFERENCE.exists():
        results["reference_onnx_community_q8"] = compare(REFERENCE, base, tok, texts, id2label)
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
