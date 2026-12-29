# NER evaluation: comparison

Entity F1 (exact span and type, PERSON and ORG) at each model's masking threshold (in brackets), through the extension's own decoding, written by `node scripts/eval-ner.ts --compare`. Evaluation split of eval/dataset (never trained on, never used to choose a model or a threshold) and CoNLL-2003 English test (PER and ORG only; the CoNLL figure for the release gate is eval_conll.py's argmax F1 over all four types).

## By region (PERSON and ORG)

| | `promptveil-ner-interim-1` (0.40) | `promptveil-ner-p12-2` (0.60) | `promptveil-ner-p12-3` (0.60; Han 0.90, Arabic 0.93, Devanagari 0.99) | `promptveil-ner-p12-4` (0.60; Arabic 0.65) |
| --- | ---: | ---: | ---: | ---: |
| US | 82.5 | 92.5 | 92.1 | 91.3 |
| GB | 80.3 | 93.5 | 89.9 | 89.6 |
| CA | 75.0 | 92.5 | 90.5 | 91.1 |
| BR | 67.5 | 86.4 | 84.9 | 82.9 |
| IN | 71.0 | 84.9 | 85.4 | 83.5 |
| CN | 50.5 | 90.7 | 88.3 | 92.9 |
| SG | 84.2 | 91.4 | 92.1 | 90.5 |
| ZA | 72.9 | 91.1 | 88.4 | 87.3 |
| ES | 61.3 | 79.3 | 76.6 | 80.0 |
| IT | 68.5 | 89.1 | 89.3 | 90.9 |
| FR | 72.1 | 86.3 | 87.9 | 83.7 |
| DE | 71.9 | 83.8 | 84.2 | 83.9 |
| AFRICA | 67.1 | 90.4 | 88.1 | 89.1 |
| SEA | 57.2 | 85.5 | 81.0 | 89.3 |
| **All regions** | 70.5 | 88.4 | 87.0 | 87.6 |
| PERSON | 76.8 | 91.9 | 90.3 | 90.3 |
| ORG | 58.7 | 80.5 | 80.5 | 82.0 |

## Hard cases (PERSON and ORG)

| | `promptveil-ner-interim-1` (0.40) | `promptveil-ner-p12-2` (0.60) | `promptveil-ner-p12-3` (0.60; Han 0.90, Arabic 0.93, Devanagari 0.99) | `promptveil-ner-p12-4` (0.60; Arabic 0.65) |
| --- | ---: | ---: | ---: | ---: |
| none | 73.6 | 87.8 | 86.0 | 86.8 |
| lowercase | 15.6 | 87.9 | 89.8 | 72.9 |
| ordinary-words | 0.0 | 0.0 | 0.0 | 0.0 |
| person-org | 66.5 | 97.9 | 97.9 | 99.4 |
| public | 88.0 | 89.0 | 85.9 | 85.7 |
| script | 17.2 | 85.7 | 85.6 | 93.6 |
| word-name | 74.0 | 93.9 | 96.0 | 96.5 |

## False alarms: stray spans per 100 prompts

Spans at the threshold that overlap no real name or organisation (an ordinary word masked, or a save blocked). The "ordinary-words" prompts hold no names at all, so this is the only figure for them (their F1 is 0 by definition).

| | `promptveil-ner-interim-1` (0.40) | `promptveil-ner-p12-2` (0.60) | `promptveil-ner-p12-3` (0.60; Han 0.90, Arabic 0.93, Devanagari 0.99) | `promptveil-ner-p12-4` (0.60; Arabic 0.65) |
| --- | ---: | ---: | ---: | ---: |
| All prompts | 27.7 (466) | 9.9 (167) | 6.8 (115) | 7.2 (121) |
| none | 40.2 (461) | 13.7 (157) | 9.7 (111) | 10.0 (115) |
| lowercase | 2.3 (2) | 0.0 (0) | 0.0 (0) | 0.0 (0) |
| ordinary-words | 0.0 (0) | 0.0 (0) | 0.0 (0) | 0.0 (0) |
| person-org | 0.0 (0) | 0.0 (0) | 0.0 (0) | 0.0 (0) |
| public | 0.0 (0) | 0.0 (0) | 0.0 (0) | 0.0 (0) |
| script | 2.8 (3) | 9.4 (10) | 3.8 (4) | 5.7 (6) |
| word-name | 0.0 (0) | 0.0 (0) | 0.0 (0) | 0.0 (0) |

## CoNLL-2003 test (PER and ORG, at the threshold)

| | `promptveil-ner-interim-1` (0.40) | `promptveil-ner-p12-2` (0.60) | `promptveil-ner-p12-3` (0.60; Han 0.90, Arabic 0.93, Devanagari 0.99) | `promptveil-ner-p12-4` (0.60; Arabic 0.65) |
| --- | ---: | ---: | ---: | ---: |
| PERSON | 89.6 | 91.3 | 90.3 | 92.2 |
| ORG | 81.7 | 85.6 | 84.9 | 83.6 |
| Both | 85.6 | 88.4 | 87.5 | 87.8 |
