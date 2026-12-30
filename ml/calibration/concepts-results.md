# Concept matching: calibration and evaluation

Model `promptveil-embed-minilm-1` (onnxruntime-node (CPU), same weights, tokenizer and pooling as the extension), run by `node scripts/calibrate-concepts.ts` in `extension/` on 13th Gen Intel(R) Core(TM) i7-13620H (2 s). Data: eval/concepts (`python generate.py`): six fictional concepts with a description, keywords and two example sentences each, as a user would define them; sentences about one of them ("about"), ordinary prompts ("plain") and the concepts' subjects asked in general, not about the user ("general", labelled no match). Validation and evaluation come from disjoint templates and fillers. Validation: 63 about, 34 plain, 12 general sentences; evaluation: 55, 35, 12.

Every sentence is matched against all six concepts. Found: the sentence's own concept matched; a false alarm: a concept matched a sentence about no concept or about another one. Meaning: cosine of the sentence's embedding and the closest of the concept's description and examples; sentences of fewer than three words are matched by keywords only.

Choice: on the validation split, the highest F1 among thresholds with precision at least 80.0 % (ties: the higher threshold): **0.250**. The evaluation split is used only for the figures below.

## Evaluation split at 0.250

| | Precision | Recall | F1 | Found | False alarms | Missed | Alarms on plain prompts | Alarms on general questions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Keywords and meaning (as shipped) | 76.6 | 89.1 | 82.3 | 49 | 15 | 6 | 1 / 35 | 10 / 12 |
| Meaning only | 75.8 | 85.5 | 80.3 | 47 | 15 | 8 | 1 / 35 | 9 / 12 |
| Keywords only | 81.3 | 23.6 | 36.6 | 13 | 3 | 42 | 0 / 35 | 3 / 12 |

Per concept (its own sentences and every sentence about no concept; false alarms: this concept matching a sentence about none):

| | Precision | Recall | F1 | Found | False alarms | Missed | Alarms on plain prompts | Alarms on general questions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| health | 88.9 | 88.9 | 88.9 | 8 | 1 | 1 | 0 / 35 | 1 / 12 |
| legal case | 81.8 | 90.0 | 85.7 | 9 | 2 | 1 | 0 / 35 | 2 / 12 |
| money trouble | 80.0 | 88.9 | 84.2 | 8 | 2 | 1 | 0 / 35 | 2 / 12 |
| Project Falcon | 81.8 | 100.0 | 90.0 | 9 | 2 | 0 | 0 / 35 | 2 / 12 |
| job search | 83.3 | 100.0 | 90.9 | 10 | 2 | 0 | 1 / 35 | 1 / 12 |
| family problems | 71.4 | 62.5 | 66.7 | 5 | 2 | 3 | 0 / 35 | 2 / 12 |

## Validation split

At 0.250:

| | Precision | Recall | F1 | Found | False alarms | Missed | Alarms on plain prompts | Alarms on general questions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Keywords and meaning | 82.2 | 95.2 | 88.2 | 60 | 13 | 3 | 2 / 34 | 11 / 12 |
| Meaning only | 80.6 | 92.1 | 85.9 | 58 | 14 | 5 | 2 / 34 | 10 / 12 |
| Keywords only | 85.7 | 19.1 | 31.2 | 12 | 2 | 51 | 0 / 34 | 2 / 12 |

Curve (keywords and meaning; meaning only):

| Threshold | P | R | F1 | Meaning-only P | R | F1 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.200 | 74.7 | 98.4 | 84.9 | 72.3 | 95.2 | 82.2 |
| 0.225 | 79.2 | 96.8 | 87.1 | 77.6 | 93.7 | 84.9 |
| 0.250 ◀ | 82.2 | 95.2 | 88.2 | 80.6 | 92.1 | 85.9 |
| 0.275 | 83.1 | 93.7 | 88.1 | 81.4 | 90.5 | 85.7 |
| 0.300 | 84.8 | 88.9 | 86.8 | 83.1 | 85.7 | 84.4 |
| 0.325 | 83.9 | 82.5 | 83.2 | 82.0 | 79.4 | 80.7 |
| 0.350 | 84.5 | 77.8 | 81.0 | 82.5 | 74.6 | 78.3 |
| 0.375 | 84.3 | 68.3 | 75.4 | 80.8 | 60.3 | 69.1 |
| 0.400 | 84.4 | 60.3 | 70.4 | 80.5 | 52.4 | 63.5 |
| 0.425 | 85.0 | 54.0 | 66.0 | 84.4 | 42.9 | 56.8 |
| 0.450 | 88.6 | 49.2 | 63.3 | 88.5 | 36.5 | 51.7 |
| 0.475 | 86.2 | 39.7 | 54.4 | 84.2 | 25.4 | 39.0 |
| 0.500 | 90.5 | 30.2 | 45.2 | 90.9 | 15.9 | 27.0 |
| 0.525 | 86.7 | 20.6 | 33.3 | 80.0 | 6.3 | 11.8 |
| 0.550 | 85.7 | 19.1 | 31.2 | 100.0 | 1.6 | 3.1 |
| 0.575 | 85.7 | 19.1 | 31.2 | 100.0 | 1.6 | 3.1 |
| 0.600 | 85.7 | 19.1 | 31.2 | 0.0 | 0.0 | 0.0 |
| 0.625 | 85.7 | 19.1 | 31.2 | 0.0 | 0.0 | 0.0 |
| 0.650 | 85.7 | 19.1 | 31.2 | 0.0 | 0.0 | 0.0 |
| 0.675 | 85.7 | 19.1 | 31.2 | 0.0 | 0.0 | 0.0 |
| 0.700 | 85.7 | 19.1 | 31.2 | 0.0 | 0.0 | 0.0 |
| 0.725 | 85.7 | 19.1 | 31.2 | 0.0 | 0.0 | 0.0 |
| 0.750 | 85.7 | 19.1 | 31.2 | 0.0 | 0.0 | 0.0 |
| 0.775 | 85.7 | 19.1 | 31.2 | 0.0 | 0.0 | 0.0 |
| 0.800 | 85.7 | 19.1 | 31.2 | 0.0 | 0.0 | 0.0 |
| 0.825 | 85.7 | 19.1 | 31.2 | 0.0 | 0.0 | 0.0 |
| 0.850 | 85.7 | 19.1 | 31.2 | 0.0 | 0.0 | 0.0 |
| 0.875 | 85.7 | 19.1 | 31.2 | 0.0 | 0.0 | 0.0 |
| 0.900 | 85.7 | 19.1 | 31.2 | 0.0 | 0.0 | 0.0 |
