# NER evaluation: comparison

Entity F1 (exact span and type, PERSON and ORG) at each model's masking threshold (in brackets), through the extension's own decoding, written by `node scripts/eval-ner.ts --compare`. Evaluation split of eval/dataset (never trained on, never used to choose a model or a threshold) and CoNLL-2003 English test (PER and ORG only; the CoNLL figure for the release gate is eval_conll.py's argmax F1 over all four types).

## By region (PERSON and ORG)

| | `promptveil-ner-interim-1` (0.40) | `promptveil-ner-p12-1` (0.60) | `promptveil-ner-p12-2` (0.60) |
| --- | ---: | ---: | ---: |
| US | 82.5 | 91.6 | 92.5 |
| GB | 80.3 | 90.4 | 93.5 |
| CA | 75.0 | 88.6 | 92.5 |
| BR | 67.5 | 83.2 | 86.4 |
| IN | 71.0 | 82.7 | 84.9 |
| CN | 50.5 | 88.8 | 90.7 |
| SG | 84.2 | 88.4 | 91.4 |
| ZA | 72.9 | 88.1 | 91.1 |
| ES | 61.3 | 77.1 | 79.3 |
| IT | 68.5 | 86.4 | 89.1 |
| FR | 72.1 | 85.1 | 86.3 |
| DE | 71.9 | 81.5 | 83.8 |
| AFRICA | 67.1 | 83.3 | 90.4 |
| SEA | 57.2 | 83.0 | 85.5 |
| **All regions** | 70.5 | 85.6 | 88.4 |
| PERSON | 76.8 | 88.5 | 91.9 |
| ORG | 58.7 | 79.4 | 80.5 |

## Hard cases (PERSON and ORG)

| | `promptveil-ner-interim-1` (0.40) | `promptveil-ner-p12-1` (0.60) | `promptveil-ner-p12-2` (0.60) |
| --- | ---: | ---: | ---: |
| none | 73.6 | 85.0 | 87.8 |
| lowercase | 15.6 | 89.5 | 87.9 |
| ordinary-words | 0.0 | 0.0 | 0.0 |
| person-org | 66.5 | 95.3 | 97.9 |
| public | 88.0 | 85.7 | 89.0 |
| script | 17.2 | 85.7 | 85.7 |
| word-name | 74.0 | 93.9 | 93.9 |

## False alarms: stray spans per 100 prompts

Spans at the threshold that overlap no real name or organisation (an ordinary word masked, or a save blocked). The "ordinary-words" prompts hold no names at all, so this is the only figure for them (their F1 is 0 by definition).

| | `promptveil-ner-interim-1` (0.40) | `promptveil-ner-p12-1` (0.60) | `promptveil-ner-p12-2` (0.60) |
| --- | ---: | ---: | ---: |
| All prompts | 27.7 (466) | 14.6 (245) | 9.9 (167) |
| none | 40.2 (461) | 16.0 (184) | 13.7 (157) |
| lowercase | 2.3 (2) | 0.0 (0) | 0.0 (0) |
| ordinary-words | 0.0 (0) | 50.0 (42) | 0.0 (0) |
| person-org | 0.0 (0) | 0.0 (0) | 0.0 (0) |
| public | 0.0 (0) | 0.0 (0) | 0.0 (0) |
| script | 2.8 (3) | 17.9 (19) | 9.4 (10) |
| word-name | 0.0 (0) | 0.0 (0) | 0.0 (0) |

## CoNLL-2003 test (PER and ORG, at the threshold)

| | `promptveil-ner-interim-1` (0.40) | `promptveil-ner-p12-1` (0.60) | `promptveil-ner-p12-2` (0.60) |
| --- | ---: | ---: | ---: |
| PERSON | 89.6 | 92.0 | 91.3 |
| ORG | 81.7 | 85.4 | 85.6 |
| Both | 85.6 | 88.7 | 88.4 |
