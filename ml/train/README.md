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
  (ner-p12-3: distilbert-ner, round 4).

## Result (ner-p12-3)

distilbert-ner, 5 epochs, address words labelled LOC, round 4: the round-3
data plus prompts written wholly in Chinese, Arabic, Hindi or Thai and
verb-plus-name templates. Evaluation split F1 86.89 argmax and 87.0 in the
extension (interim 69.89 / 70.5), every region above the interim (lowest ES
73.68 argmax, 76.6 in the extension), CoNLL-2003 test 89.75 int8, 65.85 MB.
Spans in Han, Arabic or Devanagari script have thresholds of their own,
chosen on the validation split, which keep ordinary words in name-free
prompts in those scripts unmasked in all but 1, 1 and 7 of 42 probe
prompts. ner-p12-2 (round 3, 88.74 argmax) masked such words in nearly
every one; ner-p12-1 (round 2) marked sign-offs such as "Regards" as names.
Both are superseded. A pruned multilingual base trained on the same data
(round 5) found more names in those scripts but missed the false-alarm
rule. The comparison of all candidates is in `ml/evaluation/candidates.md`;
the release, thresholds and latency in `release/MODEL_CARD.md`.
