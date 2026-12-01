# NER threshold calibration and regional coverage

`results.md` and `results.json` are written by `npm run calibrate:ner` in
`extension/` (script: `extension/scripts/calibrate-ner.ts`). They hold
aggregates and a few fictional examples only.

The script runs the shipped model (onnxruntime-node on the CPU, the same
weights, tokenizer, classification code and span decoding as the extension,
one sentence at a time) on two sets:

- the CoNLL-2003 English test set, read from a local copy
  (default `ml/convert/out/conll2003`, or `-- --conll <folder>`); research use
  only, never committed (source and terms in `ml/convert/release/MODEL_CARD.md`);
- a fictional multi-region prompt set generated at run time from the stand-in
  word lists of every bundled locale (six templates, seed 20261130).

Scoring is entity level (exact span and type), plus overlap recall (a value
partly masked) and stray precision (only spans over no real name or
organisation count as wrong). The threshold rule is stated in `results.md`.
