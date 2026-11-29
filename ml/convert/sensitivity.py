"""Quantisation sensitivity: for each weight MatMul, quantise everything else
(int8 per channel, embeddings uint8) and keep that one in fp32, then measure
agreement with the fp32 export. Exploration only (results guide convert.py).
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
from onnxruntime.quantization import QuantType, quantize_dynamic
from transformers import AutoTokenizer

HERE = Path(__file__).resolve().parent
FP32 = HERE / "out" / "fp32" / "model.onnx"
OUT = HERE / "out" / "sensitivity"
THRESHOLD = 0.6


def softmax(x: np.ndarray) -> np.ndarray:
    e = np.exp(x - x.max(-1, keepdims=True))
    return e / e.sum(-1, keepdims=True)


def probs(s: ort.InferenceSession, ids: list[int]) -> np.ndarray:
    x = np.array([ids], dtype=np.int64)
    (logits,) = s.run(["logits"], {"input_ids": x, "attention_mask": np.ones_like(x)})
    return softmax(logits[0])


def main() -> None:
    texts = json.loads((HERE / "parity_texts.json").read_text("utf-8"))
    tok = AutoTokenizer.from_pretrained(HERE / "out" / "source")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    base = ort.InferenceSession(str(FP32), options, providers=["CPUExecutionProvider"])
    inputs = []
    for text in texts:
        ids = tok(text)["input_ids"]
        inputs.append((ids, tok.convert_ids_to_tokens(ids), probs(base, ids)))
    graph = onnx.load(str(FP32), load_external_data=False).graph
    weights = {i.name for i in graph.initializer}
    candidates = [n.name for n in graph.node if n.op_type == "MatMul" and n.input[1] in weights]
    OUT.mkdir(parents=True, exist_ok=True)
    results = []
    for name in candidates:
        first, final = OUT / "a.onnx", OUT / "b.onnx"
        quantize_dynamic(FP32, first, op_types_to_quantize=["MatMul"], per_channel=True, reduce_range=False,
                         weight_type=QuantType.QInt8, nodes_to_exclude=[name], extra_options={"MatMulConstBOnly": True})
        quantize_dynamic(first, final, op_types_to_quantize=["Gather"], per_channel=False, reduce_range=False,
                         weight_type=QuantType.QUInt8)
        s = ort.InferenceSession(str(final), options, providers=["CPUExecutionProvider"])
        same = total = confident = 0
        for ids, pieces, pa in inputs:
            pb = probs(s, ids)
            la, lb = pa.argmax(-1), pb.argmax(-1)
            same += int((la == lb).sum())
            total += len(ids)
            for i, piece in enumerate(pieces):
                if piece.startswith("##") or piece in ("[CLS]", "[SEP]"):
                    continue
                if la[i] != lb[i] and pa[i].max() >= THRESHOLD:
                    confident += 1
        results.append({"fp32_node": name, "agreement": round(same / total, 5), "confident_changes": confident,
                        "mb": round(final.stat().st_size / 2**20, 1)})
        print(json.dumps(results[-1]), flush=True)
    (OUT / "results.json").write_text(json.dumps(results, indent=2), "utf-8")


if __name__ == "__main__":
    main()
