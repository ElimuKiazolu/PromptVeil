# Sentence-embedding model (concept masking)

`convert.py` turns sentence-transformers/all-MiniLM-L6-v2 (Apache-2.0,
pinned revision) into the int8 ONNX model PromptVeil uses to find sentences
about the user's private topics. Nothing is trained; the steps are export,
quantisation (ml/convert's), a parity check against the fp32 export and the
release folder.

    ../convert/.venv/Scripts/python -I convert.py --install promptveil-embed-minilm-1

`release/` holds LICENSE, NOTICE and MODEL_CARD.md of the released model
(GitHub release `embed-minilm-1`); `extension/scripts/models.json` pins
every file. The threshold is calibrated by
`extension/scripts/calibrate-concepts.ts` on `eval/concepts`.
