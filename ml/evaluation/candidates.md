# NER candidates (P12): comparison

Evaluation split of eval/dataset (1,680 fictional prompts, 120 per region; never trained on or used for choices), PERSON and ORG entity F1 in percent, exact character span and type, argmax labels, int8 model through onnxruntime on the CPU (`ml/train/evaluate.py`). CoNLL-2003 English test: overall entity F1 over all four types, int8 (`ml/convert/eval_conll.py`). CPU time: evaluate.py's time for the whole split on an i7-13620H (relative speed only; the extension's latency is in ml/train/release/MODEL_CARD.md). GPU: Kaggle T4 training time. Targets: every region above the interim, no region below 75, int8 ≤ 70 MB, CoNLL ≥ 87.32 (interim 88.32 − 1).

| Candidate | int8 MB | ALL | lowest region | CoNLL test | CPU time (s) | GPU |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| interim (ner-interim-1) | 65.85 | 69.89 | 50.77 (CN) | 88.32 | 33.3 | — |
| distilbert-ner, round 1 (3 ep., addresses ignored) | 65.85 | 79.89 | 68.42 (ES) | 88.98 | 33.1 | 0.11 h |
| distilbert-ner, round 2 (5 ep., addresses LOC) = ner-p12-1 (superseded) | 65.85 | 84.90 | 75.06 (ES) | 89.38 | 32.0 | 0.19 h |
| distilbert-ner, round 3 (round 2 + sign-off and imperative templates) = ner-p12-2 (superseded) | 65.85 | 88.74 | 76.71 (ES) | 89.59 | 13.4 | 0.19 h |
| distilbert-ner, round 4 (round 3 + native-script prompts and verb-plus-name templates) = **ner-p12-3** | 65.85 | 86.89 | 73.68 (ES) | 89.75 | 8.4 | 0.20 h |
| mdistilbert-pruned 32k, round 1 (3 ep.) | 68.16 | 77.18 | 67.74 (ES) | 87.25 | 34.2 | 0.12 h |
| mdistilbert-pruned 32k, round 2 (5 ep., addresses LOC) | 68.16 | 84.96 | 75.75 (ES) | 86.76 | 34.2 | 0.19 h |
| mdistilbert-pruned 32k, round 5 (5 ep., round-4 data) | 68.16 | 87.60 | 77.46 (ES) | 88.05 | 48.9 | 0.20 h |
| multilingual MiniLM-L12 (3 ep.) | 118.39 | 74.28 | 64.02 (ES) | 90.02 | 28.6 | 0.14 h |

Per region (F1):

| Region | interim | distilbert-ner-r1 | distilbert-ner-r2 | distilbert-ner-r3 | distilbert-ner-r4 | mdistilbert-pruned-r1 | mdistilbert-pruned-r2 | mdistilbert-pruned-r5 | minilm-multilingual |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| US | 82.65 | 84.32 | 90.11 | 94.23 | 92.63 | 80.00 | 88.22 | 89.93 | 76.58 |
| GB | 82.27 | 83.30 | 88.43 | 94.64 | 90.11 | 76.80 | 89.98 | 91.61 | 74.69 |
| CA | 76.89 | 85.16 | 87.67 | 93.33 | 90.95 | 82.45 | 89.77 | 91.08 | 76.80 |
| BR | 65.67 | 76.95 | 84.42 | 87.56 | 85.32 | 74.33 | 82.71 | 84.98 | 74.39 |
| IN | 69.69 | 80.69 | 89.30 | 91.12 | 89.72 | 75.88 | 84.72 | 89.36 | 74.80 |
| CN | 50.77 | 82.23 | 86.18 | 89.40 | 90.02 | 84.97 | 86.12 | 91.00 | 76.40 |
| SG | 84.06 | 87.09 | 87.36 | 91.16 | 92.09 | 85.20 | 87.38 | 91.94 | 75.44 |
| ZA | 75.34 | 83.19 | 86.64 | 91.24 | 89.10 | 76.43 | 85.45 | 86.87 | 78.83 |
| ES | 57.56 | 68.42 | 75.06 | 76.71 | 73.68 | 67.74 | 75.75 | 77.46 | 64.02 |
| IT | 68.60 | 79.59 | 85.26 | 89.04 | 87.87 | 76.21 | 88.18 | 90.35 | 72.11 |
| FR | 69.91 | 73.55 | 81.46 | 84.26 | 85.52 | 72.57 | 78.98 | 81.99 | 71.66 |
| DE | 69.43 | 78.21 | 81.74 | 84.86 | 82.57 | 74.06 | 82.24 | 83.96 | 75.00 |
| AFRICA | 64.47 | 80.09 | 83.94 | 89.20 | 87.50 | 81.48 | 83.53 | 88.21 | 79.22 |
| SEA | 56.36 | 76.92 | 81.19 | 85.84 | 79.63 | 74.04 | 86.37 | 87.79 | 70.95 |
| PERSON | 75.71 | 82.32 | 87.60 | 91.80 | 89.47 | 80.65 | 86.50 | 89.92 | 76.99 |
| ORG | 58.33 | 74.52 | 79.14 | 81.90 | 81.52 | 70.41 | 81.68 | 82.80 | 68.49 |

Hard cases (F1; "ordinary-words" prompts hold no names, so F1 is 0 by definition there and only false positives count):

| Slice | interim | distilbert-ner-r1 | distilbert-ner-r2 | distilbert-ner-r3 | distilbert-ner-r4 | mdistilbert-pruned-r1 | mdistilbert-pruned-r2 | mdistilbert-pruned-r5 | minilm-multilingual |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| lowercase | 13.33 | 85.44 | 89.19 | 87.29 | 89.80 | 70.25 | 80.45 | 73.56 | 80.88 |
| script | 18.03 | 78.15 | 83.02 | 85.38 | 87.38 | 80.58 | 88.32 | 93.05 | 74.19 |
| word-name | 72.53 | 93.88 | 95.43 | 95.38 | 97.46 | 92.86 | 91.28 | 97.96 | 94.90 |
| person-org | 66.27 | 98.52 | 95.32 | 97.92 | 97.92 | 99.40 | 99.40 | 99.40 | 89.29 |
| public | 88.24 | 84.82 | 85.71 | 88.84 | 86.16 | 83.93 | 86.16 | 85.52 | 84.63 |
| none | 72.84 | 78.23 | 84.31 | 88.28 | 85.55 | 74.71 | 83.52 | 86.85 | 71.32 |

Notes:

- MiniLM (118.4 MB int8) is over the 70 MB limit and uses a SentencePiece tokenizer the extension's aligner does not support; vocabulary pruning would be needed to ship it.
- mdistilbert-pruned: distilbert-base-multilingual-cased with its vocabulary pruned to 32,000 tokens of the supported languages (`prune_vocab.py`); round 2 misses the CoNLL floor (86.76 < 87.32).
- fp32 against int8 for ner-p12-1: ALL 85.06 / 84.90, lowest region ES 75.34 / 75.06, CoNLL 89.47 / 89.38; for ner-p12-2: ALL 88.66 / 88.74, ES 77.98 / 76.71, CoNLL 89.68 / 89.59.
- ner-p12-1 marked e-mail sign-offs ("Regards") and sentence-initial verbs ("Mark the date") as names and failed six browser tests that pass with the interim; round 3 adds 15 training and 4 validation templates for these cases (evaluation split unchanged). On the evaluation split its false alarms fall from 14.6 to 9.9 per 100 prompts (interim 27.7; comparison.md), and none of its sign-off or verb probes is tagged.
- Through the extension's own decoding at the calibrated thresholds (interim 0.40, ner-p12-1 and ner-p12-2 0.60): see comparison.md.
- Per-region figures rest on 120 prompts each; ES cleared the 75 floor by 0.06 points with ner-p12-1 and by 1.71 with ner-p12-2, within sampling error (bootstrap intervals planned for P13).
- Round 4 (ner-p12-3) adds 2,400 training and 224 validation prompts written wholly in Chinese, Arabic, Hindi or Thai and 8 verb-plus-name templates; the evaluation split is unchanged. ner-p12-2 masked ordinary words in almost every name-free prompt of the native-script probe set (probe-native.md); round 4 cuts that to 7, 25, 6 and 0 of 42 prompts (Arabic, Hindi, Chinese, Thai), and per-script thresholds chosen on the validation split (Han 0.90, Arabic 0.93, Devanagari 0.99) to 1, 7, 1 and 0 (interim 1, 0, 0, 0). Its lowest region by argmax is ES 73.68 (76.6 in the extension, the figure that ships; ner-p12-2 76.71 / 79.3).
- The English cased vocabulary makes 98.6 % of Thai and 76.9 % of Han word pieces in the probe set unknown tokens; the pruned multilingual vocabulary has 0–0.2 %. Round 5 therefore trained mdistilbert-pruned on the round-4 data, with release rules set for it in advance: regions judged in the extension at the calibrated thresholds (lowest ES 80.0, every region above the interim), CoNLL at least 86.3 (88.05), native-probe false alarms at or near the interim's with per-script thresholds from validation allowed. It finds far more names inside native-script sentences (exact: Han 100 %, Devanagari 93.3 %, Thai 76.0 %, Arabic 64.0 %; ner-p12-3 32.0, 40.0, 44.0, 16.0 %) and masks nothing in name-free Han and Thai prompts, but masks ordinary words in 6 of 42 Arabic and 9 of 42 Devanagari ones (no threshold chosen on validation removes them: the spans score up to 1.0) and scores 72.9 on lower-case names in the extension (ner-p12-3 89.8). It missed the false-alarm rule, so ner-p12-3 shipped.
- CPU times for rounds 4 and 5 were measured hours apart while the laptop's speed varied several-fold, so they do not compare; per pass the two int8 models run equally fast (56 and 59 ms for one 26–30-token sentence, onnxruntime, one thread).
