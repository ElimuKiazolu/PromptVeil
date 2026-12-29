# Native-script probe

Written by `node scripts/eval-ner-probe.ts`: 328 prompts of eval/dataset/out/probe-native.jsonl, whole prompts in Chinese (Han), Arabic, Hindi (Devanagari) and Thai, from templates of their own and names never used in training or validation; the extension's own decoding, one sentence at a time. `promptveil-ner-interim-1` masks from 0.40, possible from 0.30; `promptveil-ner-p12-2` masks from 0.60, possible from 0.20; `promptveil-ner-p12-3` masks from 0.60, possible from 0.20 (Han: 0.90, possible from 0.90; Arabic: 0.93, possible from 0.93; Devanagari: 0.99, possible from 0.99); `promptveil-ner-p12-4` masks from 0.60, possible from 0.20 (Arabic: 0.65, possible from 0.65).

## Name-free prompts: false alarms

Masked spans (prompts with any) and "possible" spans, which open the Review panel at send (prompts with any).

| Script | `promptveil-ner-interim-1` | `promptveil-ner-p12-2` | `promptveil-ner-p12-3` | `promptveil-ner-p12-4` |
| --- | ---: | ---: | ---: | ---: |
| Arabic | 1 (1/42); possible 0 (0) | 53 (42/42); possible 3 (3) | 1 (1/42); possible 0 (0) | 6 (6/42); possible 0 (0) |
| Devanagari | 0 (0/42); possible 0 (0) | 55 (42/42); possible 2 (2) | 7 (7/42); possible 0 (0) | 9 (9/42); possible 1 (1) |
| Han | 0 (0/42); possible 0 (0) | 43 (41/42); possible 5 (5) | 1 (1/42); possible 0 (0) | 0 (0/42); possible 0 (0) |
| Thai | 0 (0/42); possible 0 (0) | 42 (42/42); possible 0 (0) | 0 (0/42); possible 0 (0) | 0 (0/42); possible 0 (0) |

## Prompts with names: recall

PERSON and ORG values found with exact span and type, percent (overlap in brackets), and stray spans.

| Script | `promptveil-ner-interim-1` | `promptveil-ner-p12-2` | `promptveil-ner-p12-3` | `promptveil-ner-p12-4` |
| --- | ---: | ---: | ---: | ---: |
| Arabic | 0.0 (0.0) of 50; stray 0 | 0.0 (10.0) of 50; stray 2 | 16.0 (40.0) of 50; stray 5 | 64.0 (86.0) of 50; stray 10 |
| Devanagari | 0.0 (0.0) of 45; stray 0 | 11.1 (17.8) of 45; stray 18 | 40.0 (53.3) of 45; stray 2 | 93.3 (100.0) of 45; stray 1 |
| Han | 2.0 (4.0) of 50; stray 0 | 4.0 (10.0) of 50; stray 10 | 32.0 (44.0) of 50; stray 0 | 100.0 (100.0) of 50; stray 0 |
| Thai | 0.0 (2.0) of 50; stray 0 | 0.0 (10.0) of 50; stray 0 | 44.0 (60.0) of 50; stray 0 | 76.0 (90.0) of 50; stray 0 |
