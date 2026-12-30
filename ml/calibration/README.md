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

## Hybrid name detection (P7.4)

`names-results.md` and `names-results.json` are written by
`npm run measure:names` (`extension/scripts/measure-names.ts`): PERSON recall
of the model alone and of the model with the name lists
(`extension/src/core/detect/names/`) on fictional prompts in Chinese,
Japanese, Korean, Arabic, Russian, Turkish and lower-case English (with and
without a cue), and the name lists' false positives on CoNLL-2003 (as written
and lower-cased) and on Tatoeba sentences.

Tatoeba sentences (https://tatoeba.org, CC BY 2.0 FR) are for evaluation
only: `python -I ml/calibration/fetch_tatoeba.py` downloads the per-language
exports listed with their SHA-256 in `tatoeba-sources.json` into `tatoeba/`
(gitignored) and keeps the first 5,000 sentences per language. Exports change
weekly; `--update` records new checksums after review.

## Private topics (FB-1.4)

`concepts-results.md` and `concepts-results.json` are written by
`node scripts/calibrate-concepts.ts` in `extension/` (data: `eval/concepts`,
`python generate.py` first): the sentence-embedding model
(`promptveil-embed-minilm-1`) and the extension's concept matcher on six
fictional topics; the similarity threshold is chosen on the validation
split and precision, recall and F1 are reported on the evaluation split.
