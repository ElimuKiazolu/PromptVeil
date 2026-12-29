# NER threshold calibration and regional coverage

Model `promptveil-ner-p12-3` (onnxruntime-node (CPU), same weights and decoding as the extension), run by `node scripts/calibrate-ner.ts --model promptveil-ner-p12-3` in `extension/` on 13th Gen Intel(R) Core(TM) i7-13620H (88 s). Entity level, exact span and type; "overlap R" counts a value as found when a span of its type overlaps it (it would be partly masked). Span score = mean of its words' probabilities, as the extension computes it; one sentence at a time.

"Stray P" counts as wrong only spans that overlap no real name or organisation (a span over ordinary words, which garbles the prompt or blocks a save); a span cut too short or too long, or of the other type, still masks a real value and counts as right there.

Choice: among thresholds whose stray precision is at least 85.0 % on both sets, those whose recall (PERSON and ORG together, exact and overlap) is within 0.5 points of the best on the multi-region validation split; of these the highest: **0.60**. "Possible" band (shown in Review, P9, never masked automatically): scores from **0.20** up to it, the lowest bound at which spans in the band are still at least 50.0 % stray-precise on both sets.

## Per-script limits

Name-free validation prompts written wholly in one script: spans in that script masked at each threshold (each one a false alarm), and exact recall of the split's values written in it. Chosen per script: the lowest threshold from 0.60 at which none is masked (the fewest when none reaches zero), and the lowest "possible" floor from 0.20 at which none is possible either. A script whose values equal the model's uses the model's.

| Script | Name-free prompts | Values | Threshold | Possible from | Masked there | Possible there |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Han | 24 | 175 | 0.90 | 0.90 | 0 | 0 |
| Arabic | 24 | 77 | 0.93 | 0.93 | 0 | 0 |
| Devanagari | 24 | 90 | 0.99 | 0.99 | 3 | 0 |
| Thai | 24 | 96 | 0.60 | 0.20 | 0 | 0 |

| Script | 0.60 | 0.65 | 0.70 | 0.75 | 0.80 | 0.85 | 0.90 | 0.93 | 0.95 | 0.97 | 0.98 | 0.99 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Han masked / recall | 15 / 80.0 | 9 / 75.4 | 9 / 75.4 | 9 / 74.9 | 9 / 74.3 | 9 / 74.3 | 0 / 73.1 | 0 / 72.0 | 0 / 71.4 | 0 / 70.3 | 0 / 69.7 | 0 / 68.0 |
| Arabic masked / recall | 2 / 63.6 | 2 / 63.6 | 2 / 63.6 | 2 / 62.3 | 2 / 61.0 | 1 / 61.0 | 1 / 61.0 | 0 / 59.7 | 0 / 59.7 | 0 / 58.4 | 0 / 58.4 | 0 / 55.8 |
| Devanagari masked / recall | 13 / 84.4 | 13 / 84.4 | 10 / 84.4 | 10 / 83.3 | 10 / 81.1 | 9 / 78.9 | 8 / 78.9 | 7 / 77.8 | 7 / 77.8 | 6 / 76.7 | 5 / 76.7 | 3 / 76.7 |
| Thai masked / recall | 0 / 54.2 | 0 / 52.1 | 0 / 52.1 | 0 / 47.9 | 0 / 46.9 | 0 / 46.9 | 0 / 38.5 | 0 / 38.5 | 0 / 38.5 | 0 / 37.5 | 0 / 37.5 | 0 / 35.4 |

## Multi-region validation split (fictional, eval/dataset)

3024 prompts, 26 locales: the generated dataset's validation split (its own templates and name words; see eval/dataset/DATA-CARD.md). Calibration never reads the evaluation split.

| Threshold | PERSON P | PERSON R | PERSON F1 | ORG P | ORG R | ORG F1 | All P | All R | All F1 | All overlap R | All stray P |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.20 | 89.2 | 92.1 | 90.7 | 83.2 | 84.3 | 83.8 | 87.2 | 89.5 | 88.3 | 94.1 | 95.7 |
| 0.25 | 89.2 | 92.1 | 90.7 | 83.2 | 84.3 | 83.8 | 87.2 | 89.5 | 88.3 | 94.1 | 95.7 |
| 0.30 | 89.2 | 92.1 | 90.7 | 83.2 | 84.3 | 83.8 | 87.2 | 89.5 | 88.3 | 94.1 | 95.7 |
| 0.35 | 89.2 | 92.1 | 90.7 | 83.2 | 84.3 | 83.8 | 87.2 | 89.5 | 88.3 | 94.1 | 95.7 |
| 0.40 | 89.2 | 92.1 | 90.7 | 83.2 | 84.3 | 83.8 | 87.2 | 89.5 | 88.3 | 94.1 | 95.7 |
| 0.45 | 89.3 | 92.1 | 90.7 | 83.2 | 84.3 | 83.8 | 87.2 | 89.5 | 88.3 | 94.1 | 95.8 |
| 0.50 | 89.4 | 92.1 | 90.8 | 83.2 | 84.3 | 83.8 | 87.3 | 89.5 | 88.4 | 94.0 | 95.8 |
| 0.55 | 89.6 | 92.0 | 90.8 | 83.5 | 84.3 | 83.9 | 87.5 | 89.4 | 88.5 | 93.9 | 95.9 |
| 0.60 ◀ | 89.9 | 91.9 | 90.9 | 83.6 | 84.3 | 84.0 | 87.8 | 89.3 | 88.5 | 93.8 | 95.9 |
| 0.65 | 90.4 | 91.4 | 90.9 | 83.8 | 84.2 | 84.0 | 88.2 | 89.0 | 88.5 | 93.3 | 96.0 |
| 0.70 | 90.6 | 91.2 | 90.9 | 84.1 | 84.1 | 84.1 | 88.4 | 88.8 | 88.6 | 93.0 | 96.1 |
| 0.75 | 91.1 | 90.9 | 91.0 | 84.5 | 84.0 | 84.3 | 88.8 | 88.5 | 88.7 | 92.6 | 96.3 |
| 0.80 | 91.3 | 90.5 | 90.9 | 84.9 | 83.7 | 84.3 | 89.1 | 88.2 | 88.7 | 92.1 | 96.4 |
| 0.85 | 91.8 | 90.3 | 91.0 | 85.9 | 83.6 | 84.7 | 89.8 | 88.0 | 88.9 | 91.7 | 96.5 |
| 0.90 | 92.6 | 89.9 | 91.3 | 86.6 | 82.7 | 84.6 | 90.6 | 87.5 | 89.0 | 90.9 | 97.0 |

Cased prompts only:

| Threshold | PERSON P | PERSON R | PERSON F1 | ORG P | ORG R | ORG F1 | All P | All R | All F1 | All overlap R | All stray P |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.20 | 88.8 | 92.0 | 90.4 | 84.5 | 86.3 | 85.4 | 87.4 | 90.1 | 88.7 | 94.2 | 95.5 |
| 0.25 | 88.8 | 92.0 | 90.4 | 84.5 | 86.3 | 85.4 | 87.4 | 90.1 | 88.7 | 94.2 | 95.5 |
| 0.30 | 88.8 | 92.0 | 90.4 | 84.5 | 86.3 | 85.4 | 87.4 | 90.1 | 88.7 | 94.2 | 95.5 |
| 0.35 | 88.8 | 92.0 | 90.4 | 84.5 | 86.3 | 85.4 | 87.4 | 90.1 | 88.7 | 94.2 | 95.5 |
| 0.40 | 88.9 | 92.0 | 90.4 | 84.5 | 86.3 | 85.4 | 87.4 | 90.1 | 88.7 | 94.1 | 95.5 |
| 0.45 | 88.9 | 92.0 | 90.5 | 84.5 | 86.3 | 85.4 | 87.4 | 90.1 | 88.8 | 94.1 | 95.5 |
| 0.50 | 89.1 | 92.0 | 90.5 | 84.5 | 86.3 | 85.4 | 87.5 | 90.1 | 88.8 | 94.1 | 95.6 |
| 0.55 | 89.2 | 91.9 | 90.6 | 84.8 | 86.3 | 85.6 | 87.8 | 90.0 | 88.9 | 94.0 | 95.7 |
| 0.60 ◀ | 89.5 | 91.8 | 90.6 | 85.0 | 86.3 | 85.7 | 88.0 | 89.9 | 89.0 | 93.8 | 95.7 |
| 0.65 | 90.1 | 91.3 | 90.7 | 85.2 | 86.2 | 85.7 | 88.4 | 89.5 | 89.0 | 93.3 | 95.8 |
| 0.70 | 90.3 | 91.1 | 90.7 | 85.5 | 86.1 | 85.8 | 88.6 | 89.4 | 89.0 | 93.1 | 96.0 |
| 0.75 | 90.8 | 90.7 | 90.7 | 85.8 | 86.0 | 85.9 | 89.1 | 89.1 | 89.1 | 92.6 | 96.1 |
| 0.80 | 91.0 | 90.5 | 90.7 | 86.1 | 85.7 | 85.9 | 89.3 | 88.8 | 89.1 | 92.2 | 96.2 |
| 0.85 | 91.5 | 90.2 | 90.9 | 86.9 | 85.5 | 86.2 | 90.0 | 88.6 | 89.3 | 91.9 | 96.4 |
| 0.90 | 92.4 | 89.9 | 91.1 | 87.5 | 84.7 | 86.0 | 90.7 | 88.1 | 89.4 | 91.2 | 96.9 |

Lower-case chat prompts only:

| Threshold | PERSON P | PERSON R | PERSON F1 | ORG P | ORG R | ORG F1 | All P | All R | All F1 | All overlap R | All stray P |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.20 | 96.7 | 93.6 | 95.2 | 52.9 | 46.1 | 49.3 | 83.2 | 77.9 | 80.4 | 93.6 | 100.0 |
| 0.25 | 96.7 | 93.6 | 95.2 | 52.9 | 46.1 | 49.3 | 83.2 | 77.9 | 80.4 | 93.6 | 100.0 |
| 0.30 | 96.7 | 93.6 | 95.2 | 52.9 | 46.1 | 49.3 | 83.2 | 77.9 | 80.4 | 93.6 | 100.0 |
| 0.35 | 96.7 | 93.6 | 95.2 | 52.9 | 46.1 | 49.3 | 83.2 | 77.9 | 80.4 | 93.6 | 100.0 |
| 0.40 | 96.7 | 93.6 | 95.2 | 52.9 | 46.1 | 49.3 | 83.2 | 77.9 | 80.4 | 93.6 | 100.0 |
| 0.45 | 96.7 | 93.6 | 95.2 | 52.9 | 46.1 | 49.3 | 83.2 | 77.9 | 80.4 | 93.6 | 100.0 |
| 0.50 | 96.7 | 93.6 | 95.2 | 52.9 | 46.1 | 49.3 | 83.2 | 77.9 | 80.4 | 93.6 | 100.0 |
| 0.55 | 96.7 | 93.6 | 95.2 | 52.9 | 46.1 | 49.3 | 83.2 | 77.9 | 80.4 | 93.6 | 100.0 |
| 0.60 ◀ | 96.7 | 93.6 | 95.2 | 52.9 | 46.1 | 49.3 | 83.2 | 77.9 | 80.4 | 93.6 | 100.0 |
| 0.65 | 96.7 | 93.6 | 95.2 | 52.9 | 46.1 | 49.3 | 83.2 | 77.9 | 80.4 | 93.6 | 100.0 |
| 0.70 | 96.7 | 93.6 | 95.2 | 54.5 | 46.1 | 50.0 | 83.9 | 77.9 | 80.8 | 92.8 | 100.0 |
| 0.75 | 96.7 | 93.6 | 95.2 | 54.5 | 46.1 | 50.0 | 83.9 | 77.9 | 80.8 | 92.8 | 100.0 |
| 0.80 | 97.3 | 91.7 | 94.4 | 57.1 | 46.1 | 51.1 | 85.3 | 76.6 | 80.7 | 89.8 | 100.0 |
| 0.85 | 97.3 | 91.1 | 94.1 | 60.0 | 46.1 | 52.2 | 86.5 | 76.2 | 81.0 | 88.1 | 100.0 |
| 0.90 | 97.3 | 91.1 | 94.1 | 64.3 | 46.1 | 53.7 | 88.2 | 76.2 | 81.7 | 86.4 | 100.0 |

## CoNLL-2003 English valid (3250 sentences, local copy, research use only)

| Threshold | PERSON P | PERSON R | PERSON F1 | ORG P | ORG R | ORG F1 | All P | All R | All F1 | All overlap R | All stray P |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.20 | 86.6 | 91.7 | 89.1 | 85.3 | 87.2 | 86.2 | 86.1 | 89.8 | 87.9 | 95.8 | 96.6 |
| 0.25 | 86.6 | 91.7 | 89.1 | 85.3 | 87.2 | 86.2 | 86.1 | 89.8 | 87.9 | 95.8 | 96.6 |
| 0.30 | 86.6 | 91.7 | 89.1 | 85.4 | 87.2 | 86.3 | 86.1 | 89.8 | 87.9 | 95.8 | 96.6 |
| 0.35 | 86.6 | 91.7 | 89.1 | 85.5 | 87.2 | 86.3 | 86.2 | 89.8 | 87.9 | 95.8 | 96.7 |
| 0.40 | 86.7 | 91.7 | 89.1 | 85.6 | 87.2 | 86.4 | 86.2 | 89.8 | 88.0 | 95.8 | 96.7 |
| 0.45 | 86.8 | 91.6 | 89.2 | 85.7 | 87.2 | 86.4 | 86.3 | 89.8 | 88.0 | 95.8 | 96.8 |
| 0.50 | 87.0 | 91.6 | 89.2 | 86.0 | 87.1 | 86.5 | 86.5 | 89.7 | 88.1 | 95.7 | 96.9 |
| 0.55 | 87.1 | 91.4 | 89.2 | 86.2 | 87.0 | 86.6 | 86.7 | 89.6 | 88.1 | 95.5 | 97.0 |
| 0.60 ◀ | 87.3 | 91.3 | 89.3 | 86.3 | 86.8 | 86.6 | 86.9 | 89.4 | 88.2 | 95.3 | 97.1 |
| 0.65 | 87.3 | 91.3 | 89.3 | 87.0 | 86.7 | 86.8 | 87.2 | 89.3 | 88.2 | 95.2 | 97.3 |
| 0.70 | 87.6 | 91.1 | 89.3 | 87.1 | 86.4 | 86.8 | 87.4 | 89.1 | 88.3 | 94.9 | 97.3 |
| 0.75 | 87.8 | 91.0 | 89.4 | 87.7 | 86.3 | 87.0 | 87.8 | 89.0 | 88.4 | 94.7 | 97.5 |
| 0.80 | 88.1 | 90.7 | 89.3 | 88.2 | 86.1 | 87.1 | 88.1 | 88.7 | 88.4 | 94.4 | 97.6 |
| 0.85 | 88.2 | 90.5 | 89.4 | 89.4 | 85.4 | 87.3 | 88.7 | 88.4 | 88.5 | 93.7 | 97.8 |
| 0.90 | 88.4 | 90.0 | 89.2 | 90.3 | 84.9 | 87.5 | 89.1 | 87.8 | 88.5 | 92.9 | 98.0 |

## Coverage by locale at 0.60 (cased prompts; lower-case PERSON separately)

| Locale | PERSON R | PERSON overlap R | ORG R | ORG overlap R | lower-case PERSON R |
| --- | ---: | ---: | ---: | ---: | ---: |
| en_US | 96.9 | 99.0 | 94.2 | 95.2 | 91.7 |
| en_GB | 93.8 | 96.9 | 93.3 | 94.2 | 91.7 |
| en_CA | 98.0 | 98.7 | 93.7 | 94.9 | 71.4 |
| fr_CA | 87.2 | 95.7 | 100.0 | 100.0 | 60.0 |
| pt_BR | 94.4 | 97.4 | 75.0 | 82.7 | 91.7 |
| en_IN | 93.8 | 97.2 | 86.3 | 96.3 | 100.0 |
| hi_IN | 83.1 | 92.8 | 100.0 | 100.0 | 100.0 |
| zh_CN | 78.5 | 81.9 | 92.7 | 98.5 | 0.0 |
| zh_CN-pinyin | 91.0 | 94.4 | 95.8 | 95.8 | 100.0 |
| en_SG | 94.4 | 98.0 | 95.2 | 95.2 | 91.7 |
| zu_ZA | 93.2 | 94.5 | 97.8 | 100.0 | 100.0 |
| en_ZA | 94.3 | 98.4 | 98.3 | 98.3 | 88.9 |
| es_ES | 91.3 | 94.4 | 71.2 | 96.2 | 91.7 |
| it_IT | 94.9 | 96.9 | 91.3 | 95.2 | 100.0 |
| fr_FR | 95.4 | 100.0 | 71.2 | 76.0 | 100.0 |
| de_DE | 92.8 | 95.9 | 82.7 | 82.7 | 100.0 |
| en_NG | 95.0 | 97.5 | 94.7 | 94.7 | 0.0 |
| en_KE | 94.6 | 97.3 | 95.0 | 95.0 | 0.0 |
| ar_EG | 74.1 | 88.9 | 41.7 | 54.2 | 0.0 |
| ig_NG | 100.0 | 100.0 | 79.0 | 84.2 | 100.0 |
| yo_NG | 87.1 | 90.3 | 100.0 | 100.0 | 100.0 |
| tw_GH | 100.0 | 100.0 | 100.0 | 100.0 | 100.0 |
| ha_NG | 91.7 | 95.8 | 92.9 | 92.9 | 100.0 |
| th_TH | 58.7 | 69.3 | 53.6 | 57.1 | 0.0 |
| id_ID | 97.7 | 98.9 | 82.2 | 86.7 | 100.0 |
| vi_VN | 90.9 | 93.9 | 87.5 | 90.0 | 100.0 |

## Misses at 0.60

| Kind | Count | Fictional examples |
| --- | ---: | --- |
| ORG cased: other type | 130 | en_US "Santander"; en_US "Carter PLC"; en_US "Huawei"; en_US "Morris, Lutz and Carter"; en_US "Huawei"; en_US "Santander" |
| PERSON cased: partial span | 104 | en_US "Shannon"; en_US "Samuel"; en_US "Shawn"; en_US "Ashley Stephens"; en_GB "Katherine"; en_GB "Conor" |
| PERSON cased: not found | 90 | en_US "Ashley Anderson"; en_US "Wendy Berry"; fr_CA "Grégoire Deschênes"; fr_CA "Agnès Soucy"; pt_BR "Yan da Cruz"; pt_BR "Henrique da Mata" |
| ORG cased: partial span | 59 | en_CA "Apple"; pt_BR "Alves S.A."; pt_BR "Pastor - EI"; pt_BR "das Neves Ltda."; pt_BR "Casa Grande Casa Grande Ltda."; pt_BR "Casa Grande Pastor S.A." |
| ORG lower-case: partial span | 32 | en_US "mills ltd"; en_US "brennan and sons"; en_GB "miller and sons"; en_GB "davies ltd"; en_CA "carlson holdings"; pt_BR "casa grande studios partners" |
| PERSON cased: other type | 27 | en_GB "Sharon Morris"; en_GB "Samuel"; en_GB "Victor Mills"; en_GB "Ryan Brooks"; en_GB "Holly"; en_GB "Ann Ford" |
| PERSON cased: below threshold | 15 | en_CA "April"; en_CA "Heather"; en_IN "Vamakshi Atwal"; en_IN "Ojas"; en_SG "Daren"; en_SG "Wei Li" |
| ORG cased: not found | 13 | pt_BR "Pastor"; fr_FR "Evrard"; fr_FR "Paris"; fr_FR "Blondel"; de_DE "Kranz"; de_DE "Gutknecht" |
| ORG lower-case: not found | 10 | en_US "carter health"; en_US "decker inc"; en_GB "knowles-berry"; en_CA "west and sons"; pt_BR "melo"; en_IN "bava logistics" |
| PERSON lower-case: partial span | 5 | en_US "andrew cox"; en_GB "victor hurst"; en_CA "andrew king"; pt_BR "josué pastor"; en_ZA "melinda prince" |
| PERSON lower-case: not found | 5 | en_CA "shannon parks"; fr_CA "victor"; fr_CA "victor"; en_SG "don"; es_ES "ale" |
| ORG cased: below threshold | 1 | th_TH "หจก.นิยมธรรมก่อสร้าง" |
