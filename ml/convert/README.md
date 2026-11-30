# Interim NER model conversion

Converts [dslim/distilbert-NER](https://huggingface.co/dslim/distilbert-NER)
(Apache-2.0, pinned revision) to the int8 ONNX model the extension loads.
Export and quantisation only; nothing is trained.

## Run

```sh
python -m venv .venv
.venv/Scripts/python -m pip install --only-binary=:all: -r requirements.txt
.venv/Scripts/python convert.py
```

`requirements.txt` pins every package (Python 3.14, Windows x64, CPU-only
torch from the PyTorch index). The script:

1. downloads the base model at its pinned revision into `out/source/`;
2. exports it to ONNX with Optimum (`out/fp32/`, opset 14, output checked
   against PyTorch);
3. quantises it with ONNX Runtime: MatMul weights int8 per output channel,
   then the embedding tables uint8 (`out/stage/`);
4. reports how int8 agrees with fp32 on `parity_texts.json` (fictional
   sentences);
5. assembles `out/release/` (exactly the release files: model, config,
   tokenizer, `LICENSE`, `NOTICE`, `MODEL_CARD.md`) and `out/manifest.json`
   (sizes and SHA-256).

## Accuracy gate

`eval_conll.py` measures entity-level precision, recall and F1 of the fp32
export and the int8 model on CoNLL-2003 English (conlleval / seqeval default
scoring) and fails when int8 loses more than 0.5 F1 points on the test set:

```sh
.venv/Scripts/python eval_conll.py --data <folder with test.txt> --split test
```

CoNLL-2003 is used for evaluation only and is never committed or shipped;
keep it outside the repository or under `out/`. Its source and terms are in
`release/MODEL_CARD.md`.

`out/` is not committed. The release files go to the GitHub release
`ner-interim-1`; `npm run models:fetch` in `extension/` downloads and checks
them against `extension/scripts/models.json` (or installs them from a folder
with `-- --from <dir>`).

## Exploration scripts

- `variants.py` compares quantisation settings (and the earlier
  onnx-community q8 model, if present) with the fp32 export.
- `sensitivity.py` keeps one weight MatMul at a time in fp32 and measures
  agreement, to find layers sensitive to quantisation.

Both read `out/fp32/` from a `convert.py` run and write under `out/`.
