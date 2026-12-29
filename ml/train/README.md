# Fine-tuned multi-region NER model (P12)

Trains PromptVeil's own NER model on a Kaggle GPU through the Kaggle API,
then exports, measures and releases it like the interim model
(`ml/convert`). The evaluation split of `eval/dataset` never leaves this
machine and is never trained on; checkpoints and thresholds are chosen on
the validation splits.

## Steps

```sh
# once: the Kaggle API client (its own venv; model work uses ml/convert/.venv)
py -3.14 -m venv .venv
.venv/Scripts/python -m pip install -r requirements.txt

# 1. data: eval/dataset/generate.py (train, validation, eval splits)
# 2. vocabulary corpus (Tatoeba, CC BY 2.0 FR; vocabulary choice only)
.venv/Scripts/python -I fetch_corpus.py
# 3. prune the multilingual vocabulary to fit 70 MB in int8
../convert/.venv/Scripts/python -I prune_vocab.py --size 32000
# 4. Kaggle: private dataset, GPU kernel, outputs
.venv/Scripts/python -I push.py dataset
.venv/Scripts/python -I push.py kernel [--only distilbert-ner] [--epochs 5]
.venv/Scripts/python -I push.py status
.venv/Scripts/python -I push.py output
# 5. export (ONNX, int8) and measure
../convert/.venv/Scripts/python -I export.py <candidate> [--install <model id>]
../convert/.venv/Scripts/python -I ../convert/eval_conll.py --data ../convert/out/conll2003 --root out/export/<candidate>
../convert/.venv/Scripts/python -I evaluate.py <candidate>=out/export/<candidate>
# in extension/: calibration on the validation sets, then the evaluation split
node scripts/calibrate-ner.ts --model <model id> --out results
node scripts/eval-ner.ts --model <model id> --threshold <chosen>
```

Credentials: the Kaggle client reads `KAGGLE_API_TOKEN` (or
`~/.kaggle/kaggle.json`); `push.py` never prints or writes it, and the
account name comes from the API at run time. Nothing in `out/` is
committed.

## Files

- `fetch_corpus.py`, `corpus-sources.json`: the vocabulary corpus (pinned
  checksums).
- `prune_vocab.py`: keeps 32,000 of distilbert-base-multilingual-cased's
  119,547 tokens (single characters of the supported scripts, then the most
  frequent pieces of the corpus); embedding rows copied, nothing retrained.
- `kaggle/train.py`: the kernel. Candidates, labels (the interim model's),
  data mapping (`--address-labels loc`, the default: words of ADDRESS
  spans and unlabelled cities are LOC, CoNLL's convention, except words
  with digits or no letters, which are O; `ignore` leaves them out of the
  loss; rule types O), checkpoint choice on the validation sets. Each
  candidate's tokenizer is checked before training (size against the
  embedding, no [UNK] in a fixed sentence); the pruned tokenizer is built
  from its tokenizer.json, since transformers 5.x builds a 5-token
  vocabulary from vocab.txt alone.
- `push.py`: Kaggle API steps.
- `export.py`: ONNX export (Optimum, opset 14) and ml/convert's int8
  quantisation; release folder and manifest. It writes a tokenizer class
  Transformers.js loads and sets the tokenizer's truncation back to the
  model's 512 positions (training saves its own 256).
- `evaluate.py`: one method for every candidate (also those the extension
  cannot load yet), for the comparison table.
- `release/`: LICENSE, NOTICE and MODEL_CARD.md of the released model
  (ner-p12-2: distilbert-ner, round 3).

## Result (ner-p12-2)

distilbert-ner, 5 epochs, address words labelled LOC, with sign-off and
sentence-initial verb templates added in round 3: evaluation split F1 88.74
argmax (interim 69.89), every region above the interim (lowest ES 76.71),
CoNLL-2003 test 89.59 int8, 65.85 MB. Round 2 (released as ner-p12-1, now
superseded) scored 84.90 but marked sign-offs such as "Regards" and verbs
such as "Mark" at the start of a sentence as names. The comparison of all
candidates is in `ml/evaluation/candidates.md`; the release, threshold and
latency in `release/MODEL_CARD.md`.
