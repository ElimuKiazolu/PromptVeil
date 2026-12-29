# NER candidates (P12): comparison

Evaluation split of eval/dataset (1,680 fictional prompts, 120 per region; never trained on or used for choices), PERSON and ORG entity F1 in percent, exact character span and type, argmax labels, int8 model through onnxruntime on the CPU (`ml/train/evaluate.py`). CoNLL-2003 English test: overall entity F1 over all four types, int8 (`ml/convert/eval_conll.py`). CPU time: evaluate.py's time for the whole split on an i7-13620H (relative speed only; the extension's latency is in ml/train/release/MODEL_CARD.md). GPU: Kaggle T4 training time. Targets: every region above the interim, no region below 75, int8 ≤ 70 MB, CoNLL ≥ 87.32 (interim 88.32 − 1).

| Candidate | int8 MB | ALL | lowest region | CoNLL test | CPU time (s) | GPU |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| interim (ner-interim-1) | 65.85 | 69.89 | 50.77 (CN) | 88.32 | 33.3 | — |
| distilbert-ner, round 1 (3 ep., addresses ignored) | 65.85 | 79.89 | 68.42 (ES) | 88.98 | 33.1 | 0.11 h |
| distilbert-ner, round 2 (5 ep., addresses LOC) = ner-p12-1 (superseded) | 65.85 | 84.90 | 75.06 (ES) | 89.38 | 32.0 | 0.19 h |
| **distilbert-ner, round 3 (round 2 + sign-off and imperative templates) = ner-p12-2** | 65.85 | 88.74 | 76.71 (ES) | 89.59 | 13.4 | 0.19 h |
| mdistilbert-pruned 32k, round 1 (3 ep.) | 68.16 | 77.18 | 67.74 (ES) | 87.25 | 34.2 | 0.12 h |
| mdistilbert-pruned 32k, round 2 (5 ep., addresses LOC) | 68.16 | 84.96 | 75.75 (ES) | 86.76 | 34.2 | 0.19 h |
| multilingual MiniLM-L12 (3 ep.) | 118.39 | 74.28 | 64.02 (ES) | 90.02 | 28.6 | 0.14 h |

Per region (F1):

| Region | interim | distilbert-ner-r1 | distilbert-ner-r2 | distilbert-ner-r3 | mdistilbert-pruned-r1 | mdistilbert-pruned | minilm-multilingual |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| US | 82.65 | 84.32 | 90.11 | 94.23 | 80.00 | 88.22 | 76.58 |
| GB | 82.27 | 83.30 | 88.43 | 94.64 | 76.80 | 89.98 | 74.69 |
| CA | 76.89 | 85.16 | 87.67 | 93.33 | 82.45 | 89.77 | 76.80 |
| BR | 65.67 | 76.95 | 84.42 | 87.56 | 74.33 | 82.71 | 74.39 |
| IN | 69.69 | 80.69 | 89.30 | 91.12 | 75.88 | 84.72 | 74.80 |
| CN | 50.77 | 82.23 | 86.18 | 89.40 | 84.97 | 86.12 | 76.40 |
| SG | 84.06 | 87.09 | 87.36 | 91.16 | 85.20 | 87.38 | 75.44 |
| ZA | 75.34 | 83.19 | 86.64 | 91.24 | 76.43 | 85.45 | 78.83 |
| ES | 57.56 | 68.42 | 75.06 | 76.71 | 67.74 | 75.75 | 64.02 |
| IT | 68.60 | 79.59 | 85.26 | 89.04 | 76.21 | 88.18 | 72.11 |
| FR | 69.91 | 73.55 | 81.46 | 84.26 | 72.57 | 78.98 | 71.66 |
| DE | 69.43 | 78.21 | 81.74 | 84.86 | 74.06 | 82.24 | 75.00 |
| AFRICA | 64.47 | 80.09 | 83.94 | 89.20 | 81.48 | 83.53 | 79.22 |
| SEA | 56.36 | 76.92 | 81.19 | 85.84 | 74.04 | 86.37 | 70.95 |
| PERSON | 75.71 | 82.32 | 87.60 | 91.80 | 80.65 | 86.50 | 76.99 |
| ORG | 58.33 | 74.52 | 79.14 | 81.90 | 70.41 | 81.68 | 68.49 |

Hard cases (F1; "ordinary-words" prompts hold no names, so F1 is 0 by definition there and only false positives count):

| Slice | interim | distilbert-ner-r1 | distilbert-ner-r2 | distilbert-ner-r3 | mdistilbert-pruned-r1 | mdistilbert-pruned | minilm-multilingual |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| lowercase | 13.33 | 85.44 | 89.19 | 87.29 | 70.25 | 80.45 | 80.88 |
| script | 18.03 | 78.15 | 83.02 | 85.38 | 80.58 | 88.32 | 74.19 |
| word-name | 72.53 | 93.88 | 95.43 | 95.38 | 92.86 | 91.28 | 94.90 |
| person-org | 66.27 | 98.52 | 95.32 | 97.92 | 99.40 | 99.40 | 89.29 |
| public | 88.24 | 84.82 | 85.71 | 88.84 | 83.93 | 86.16 | 84.63 |
| none | 72.84 | 78.23 | 84.31 | 88.28 | 74.71 | 83.52 | 71.32 |

Notes:

- MiniLM (118.4 MB int8) is over the 70 MB limit and uses a SentencePiece tokenizer the extension's aligner does not support; vocabulary pruning would be needed to ship it.
- mdistilbert-pruned: distilbert-base-multilingual-cased with its vocabulary pruned to 32,000 tokens of the supported languages (`prune_vocab.py`); round 2 misses the CoNLL floor (86.76 < 87.32).
- fp32 against int8 for ner-p12-1: ALL 85.06 / 84.90, lowest region ES 75.34 / 75.06, CoNLL 89.47 / 89.38; for ner-p12-2: ALL 88.66 / 88.74, ES 77.98 / 76.71, CoNLL 89.68 / 89.59.
- ner-p12-1 marked e-mail sign-offs ("Regards") and sentence-initial verbs ("Mark the date") as names and failed six browser tests that pass with the interim; round 3 adds 15 training and 4 validation templates for these cases (evaluation split unchanged). On the evaluation split its false alarms fall from 14.6 to 9.9 per 100 prompts (interim 27.7; comparison.md), and none of its sign-off or verb probes is tagged.
- Through the extension's own decoding at the calibrated thresholds (interim 0.40, ner-p12-1 and ner-p12-2 0.60): see comparison.md.
- Per-region figures rest on 120 prompts each; ES cleared the 75 floor by 0.06 points with ner-p12-1 and by 1.71 with ner-p12-2, within sampling error (bootstrap intervals planned for P13).
