# NER threshold calibration and regional coverage

Model `promptveil-ner-p12-2` (onnxruntime-node (CPU), same weights and decoding as the extension), run by `node scripts/calibrate-ner.ts --model promptveil-ner-p12-2` in `extension/` on 13th Gen Intel(R) Core(TM) i7-13620H (34 s). Entity level, exact span and type; "overlap R" counts a value as found when a span of its type overlaps it (it would be partly masked). Span score = mean of its words' probabilities, as the extension computes it; one sentence at a time.

"Stray P" counts as wrong only spans that overlap no real name or organisation (a span over ordinary words, which garbles the prompt or blocks a save); a span cut too short or too long, or of the other type, still masks a real value and counts as right there.

Choice: among thresholds whose stray precision is at least 85.0 % on both sets, those whose recall (PERSON and ORG together, exact and overlap) is within 0.5 points of the best on the multi-region validation split; of these the highest: **0.60**. "Possible" band (shown in Review, P9, never masked automatically): scores from **0.20** up to it, the lowest bound at which spans in the band are still at least 50.0 % stray-precise on both sets.

## Multi-region validation split (fictional, eval/dataset)

2800 prompts, 26 locales: the generated dataset's validation split (its own templates and name words; see eval/dataset/DATA-CARD.md). Calibration never reads the evaluation split.

| Threshold | PERSON P | PERSON R | PERSON F1 | ORG P | ORG R | ORG F1 | All P | All R | All F1 | All overlap R | All stray P |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.20 | 91.6 | 95.8 | 93.6 | 83.1 | 84.8 | 84.0 | 88.5 | 91.7 | 90.1 | 95.5 | 96.1 |
| 0.25 | 91.6 | 95.8 | 93.6 | 83.1 | 84.8 | 84.0 | 88.5 | 91.7 | 90.1 | 95.5 | 96.1 |
| 0.30 | 91.6 | 95.8 | 93.6 | 83.1 | 84.8 | 84.0 | 88.5 | 91.7 | 90.1 | 95.5 | 96.1 |
| 0.35 | 91.6 | 95.8 | 93.6 | 83.2 | 84.8 | 84.0 | 88.5 | 91.7 | 90.1 | 95.5 | 96.1 |
| 0.40 | 91.6 | 95.8 | 93.6 | 83.2 | 84.8 | 84.0 | 88.6 | 91.7 | 90.1 | 95.5 | 96.1 |
| 0.45 | 91.7 | 95.8 | 93.7 | 83.2 | 84.7 | 83.9 | 88.6 | 91.7 | 90.1 | 95.5 | 96.2 |
| 0.50 | 91.7 | 95.8 | 93.7 | 83.3 | 84.7 | 84.0 | 88.7 | 91.7 | 90.2 | 95.4 | 96.2 |
| 0.55 | 91.8 | 95.7 | 93.7 | 83.8 | 84.3 | 84.0 | 88.9 | 91.5 | 90.2 | 95.2 | 96.3 |
| 0.60 ◀ | 92.1 | 95.6 | 93.8 | 84.1 | 84.2 | 84.1 | 89.2 | 91.4 | 90.3 | 95.0 | 96.5 |
| 0.65 | 92.3 | 95.6 | 93.9 | 84.3 | 84.0 | 84.2 | 89.5 | 91.3 | 90.4 | 94.9 | 96.6 |
| 0.70 | 92.5 | 95.6 | 94.0 | 84.9 | 83.9 | 84.4 | 89.8 | 91.3 | 90.5 | 94.8 | 96.8 |
| 0.75 | 92.8 | 95.5 | 94.2 | 85.3 | 83.8 | 84.5 | 90.1 | 91.2 | 90.7 | 94.6 | 96.9 |
| 0.80 | 93.1 | 95.4 | 94.2 | 86.0 | 83.4 | 84.7 | 90.5 | 91.0 | 90.8 | 94.2 | 97.1 |
| 0.85 | 93.6 | 95.1 | 94.3 | 86.8 | 82.8 | 84.8 | 91.2 | 90.6 | 90.9 | 93.5 | 97.3 |
| 0.90 | 94.2 | 94.9 | 94.5 | 87.6 | 81.8 | 84.6 | 91.9 | 90.1 | 91.0 | 92.7 | 97.6 |

Cased prompts only:

| Threshold | PERSON P | PERSON R | PERSON F1 | ORG P | ORG R | ORG F1 | All P | All R | All F1 | All overlap R | All stray P |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.20 | 91.3 | 95.6 | 93.4 | 83.7 | 86.4 | 85.0 | 88.5 | 92.2 | 90.3 | 95.7 | 95.9 |
| 0.25 | 91.3 | 95.6 | 93.4 | 83.7 | 86.4 | 85.0 | 88.5 | 92.2 | 90.3 | 95.7 | 95.9 |
| 0.30 | 91.3 | 95.6 | 93.4 | 83.7 | 86.4 | 85.0 | 88.5 | 92.2 | 90.3 | 95.7 | 95.9 |
| 0.35 | 91.3 | 95.6 | 93.4 | 83.7 | 86.4 | 85.0 | 88.5 | 92.2 | 90.3 | 95.7 | 95.9 |
| 0.40 | 91.3 | 95.6 | 93.4 | 83.7 | 86.4 | 85.0 | 88.5 | 92.2 | 90.3 | 95.7 | 95.9 |
| 0.45 | 91.4 | 95.6 | 93.5 | 83.7 | 86.3 | 85.0 | 88.5 | 92.2 | 90.3 | 95.7 | 96.0 |
| 0.50 | 91.4 | 95.6 | 93.5 | 83.7 | 86.3 | 85.0 | 88.6 | 92.2 | 90.4 | 95.7 | 96.0 |
| 0.55 | 91.5 | 95.6 | 93.5 | 84.2 | 85.9 | 85.0 | 88.8 | 92.0 | 90.4 | 95.4 | 96.2 |
| 0.60 ◀ | 91.8 | 95.5 | 93.6 | 84.5 | 85.8 | 85.1 | 89.1 | 91.9 | 90.5 | 95.3 | 96.3 |
| 0.65 | 92.0 | 95.4 | 93.7 | 84.7 | 85.6 | 85.1 | 89.4 | 91.8 | 90.6 | 95.1 | 96.4 |
| 0.70 | 92.3 | 95.4 | 93.8 | 85.3 | 85.4 | 85.4 | 89.8 | 91.8 | 90.7 | 95.0 | 96.7 |
| 0.75 | 92.5 | 95.4 | 93.9 | 85.7 | 85.3 | 85.5 | 90.0 | 91.7 | 90.9 | 94.8 | 96.7 |
| 0.80 | 92.8 | 95.3 | 94.0 | 86.3 | 85.0 | 85.7 | 90.5 | 91.5 | 91.0 | 94.5 | 97.0 |
| 0.85 | 93.4 | 95.0 | 94.2 | 87.2 | 84.4 | 85.8 | 91.2 | 91.1 | 91.1 | 93.8 | 97.2 |
| 0.90 | 94.0 | 94.8 | 94.4 | 88.0 | 83.6 | 85.8 | 91.9 | 90.7 | 91.3 | 93.2 | 97.5 |

Lower-case chat prompts only:

| Threshold | PERSON P | PERSON R | PERSON F1 | ORG P | ORG R | ORG F1 | All P | All R | All F1 | All overlap R | All stray P |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.20 | 97.4 | 98.0 | 97.7 | 68.8 | 53.2 | 60.0 | 89.2 | 82.6 | 85.8 | 92.2 | 100.0 |
| 0.25 | 97.4 | 98.0 | 97.7 | 68.8 | 53.2 | 60.0 | 89.2 | 82.6 | 85.8 | 92.2 | 100.0 |
| 0.30 | 97.4 | 98.0 | 97.7 | 68.8 | 53.2 | 60.0 | 89.2 | 82.6 | 85.8 | 92.2 | 100.0 |
| 0.35 | 97.4 | 98.0 | 97.7 | 70.0 | 53.2 | 60.4 | 89.6 | 82.6 | 86.0 | 91.7 | 100.0 |
| 0.40 | 97.4 | 98.0 | 97.7 | 70.0 | 53.2 | 60.4 | 89.6 | 82.6 | 86.0 | 91.7 | 100.0 |
| 0.45 | 97.4 | 98.0 | 97.7 | 70.0 | 53.2 | 60.4 | 89.6 | 82.6 | 86.0 | 91.7 | 100.0 |
| 0.50 | 97.4 | 98.0 | 97.7 | 71.2 | 53.2 | 60.9 | 90.0 | 82.6 | 86.2 | 91.3 | 100.0 |
| 0.55 | 97.4 | 98.0 | 97.7 | 72.4 | 53.2 | 61.3 | 90.5 | 82.6 | 86.4 | 90.9 | 100.0 |
| 0.60 ◀ | 97.4 | 98.0 | 97.7 | 73.7 | 53.2 | 61.8 | 90.9 | 82.6 | 86.6 | 90.4 | 100.0 |
| 0.65 | 97.4 | 98.0 | 97.7 | 73.7 | 53.2 | 61.8 | 90.9 | 82.6 | 86.6 | 90.4 | 100.0 |
| 0.70 | 97.4 | 98.0 | 97.7 | 73.7 | 53.2 | 61.8 | 90.9 | 82.6 | 86.6 | 90.4 | 100.0 |
| 0.75 | 98.0 | 98.0 | 98.0 | 75.0 | 53.2 | 62.2 | 91.8 | 82.6 | 87.0 | 89.6 | 100.0 |
| 0.80 | 98.0 | 96.7 | 97.3 | 75.9 | 51.9 | 61.6 | 92.1 | 81.3 | 86.4 | 87.8 | 100.0 |
| 0.85 | 98.0 | 96.0 | 97.0 | 76.9 | 50.6 | 61.1 | 92.5 | 80.4 | 86.0 | 86.5 | 100.0 |
| 0.90 | 98.0 | 96.0 | 97.0 | 76.1 | 44.3 | 56.0 | 92.8 | 78.3 | 84.9 | 83.9 | 100.0 |

## CoNLL-2003 English valid (3250 sentences, local copy, research use only)

| Threshold | PERSON P | PERSON R | PERSON F1 | ORG P | ORG R | ORG F1 | All P | All R | All F1 | All overlap R | All stray P |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.20 | 89.0 | 93.9 | 91.4 | 85.3 | 86.8 | 86.1 | 87.5 | 90.9 | 89.2 | 96.1 | 96.3 |
| 0.25 | 89.0 | 93.9 | 91.4 | 85.3 | 86.8 | 86.1 | 87.5 | 90.9 | 89.2 | 96.1 | 96.3 |
| 0.30 | 89.0 | 93.9 | 91.4 | 85.3 | 86.8 | 86.1 | 87.5 | 90.9 | 89.2 | 96.1 | 96.3 |
| 0.35 | 89.0 | 93.9 | 91.4 | 85.3 | 86.8 | 86.1 | 87.5 | 90.9 | 89.2 | 96.1 | 96.3 |
| 0.40 | 89.1 | 93.9 | 91.4 | 85.3 | 86.8 | 86.1 | 87.6 | 90.9 | 89.2 | 96.1 | 96.4 |
| 0.45 | 89.2 | 93.9 | 91.5 | 85.5 | 86.8 | 86.2 | 87.7 | 90.9 | 89.3 | 96.0 | 96.4 |
| 0.50 | 89.2 | 93.8 | 91.4 | 85.8 | 86.8 | 86.3 | 87.8 | 90.8 | 89.3 | 95.9 | 96.5 |
| 0.55 | 89.4 | 93.8 | 91.5 | 85.9 | 86.6 | 86.3 | 88.0 | 90.7 | 89.3 | 95.8 | 96.6 |
| 0.60 ◀ | 89.6 | 93.8 | 91.6 | 86.6 | 86.5 | 86.5 | 88.4 | 90.7 | 89.5 | 95.7 | 96.8 |
| 0.65 | 89.7 | 93.8 | 91.7 | 87.3 | 86.4 | 86.8 | 88.7 | 90.7 | 89.7 | 95.6 | 97.0 |
| 0.70 | 89.8 | 93.5 | 91.6 | 87.3 | 86.1 | 86.7 | 88.8 | 90.4 | 89.5 | 95.3 | 97.1 |
| 0.75 | 89.9 | 93.3 | 91.6 | 87.8 | 85.6 | 86.7 | 89.0 | 90.1 | 89.5 | 95.0 | 97.3 |
| 0.80 | 89.9 | 93.1 | 91.5 | 88.2 | 85.5 | 86.8 | 89.2 | 89.9 | 89.6 | 94.8 | 97.4 |
| 0.85 | 90.2 | 92.7 | 91.4 | 88.9 | 85.2 | 87.0 | 89.7 | 89.5 | 89.6 | 94.3 | 97.5 |
| 0.90 | 90.6 | 91.9 | 91.2 | 89.9 | 84.6 | 87.2 | 90.3 | 88.8 | 89.6 | 93.3 | 97.8 |

## Coverage by locale at 0.60 (cased prompts; lower-case PERSON separately)

| Locale | PERSON R | PERSON overlap R | ORG R | ORG overlap R | lower-case PERSON R |
| --- | ---: | ---: | ---: | ---: | ---: |
| en_US | 97.4 | 98.4 | 89.2 | 95.5 | 100.0 |
| en_GB | 96.8 | 99.0 | 89.2 | 91.9 | 83.3 |
| en_CA | 96.1 | 96.9 | 95.9 | 98.6 | 100.0 |
| fr_CA | 95.2 | 96.8 | 92.1 | 92.1 | 100.0 |
| pt_BR | 96.8 | 97.9 | 73.9 | 83.8 | 100.0 |
| en_IN | 94.3 | 98.1 | 78.2 | 92.0 | 100.0 |
| hi_IN | 97.1 | 97.1 | 88.0 | 96.0 | 100.0 |
| zh_CN | 95.5 | 97.7 | 98.1 | 100.0 | 0.0 |
| zh_CN-pinyin | 97.3 | 98.2 | 90.3 | 95.2 | 100.0 |
| en_SG | 95.3 | 96.8 | 94.6 | 96.4 | 100.0 |
| zu_ZA | 93.7 | 94.9 | 98.0 | 98.0 | 100.0 |
| en_ZA | 97.3 | 99.1 | 91.9 | 91.9 | 100.0 |
| es_ES | 92.1 | 95.3 | 75.7 | 98.2 | 100.0 |
| it_IT | 95.3 | 96.8 | 87.4 | 95.5 | 100.0 |
| fr_FR | 96.3 | 97.9 | 80.2 | 85.6 | 100.0 |
| de_DE | 94.7 | 97.4 | 79.3 | 80.2 | 100.0 |
| en_NG | 97.5 | 100.0 | 81.8 | 81.8 | 66.7 |
| ar_EG | 96.0 | 100.0 | 66.7 | 66.7 | 0.0 |
| tw_GH | 100.0 | 100.0 | 88.2 | 94.1 | 100.0 |
| ig_NG | 92.6 | 96.3 | 100.0 | 100.0 | 0.0 |
| en_KE | 97.2 | 100.0 | 92.3 | 92.3 | 100.0 |
| ha_NG | 96.2 | 96.2 | 100.0 | 100.0 | 0.0 |
| yo_NG | 89.5 | 94.7 | 91.7 | 91.7 | 100.0 |
| th_TH | 89.8 | 94.9 | 65.7 | 77.1 | 0.0 |
| id_ID | 95.1 | 97.6 | 81.0 | 85.7 | 100.0 |
| vi_VN | 94.2 | 96.2 | 94.3 | 94.3 | 100.0 |

## Misses at 0.60

| Kind | Count | Fictional examples |
| --- | ---: | --- |
| ORG cased: other type | 141 | en_US "Martinez Group"; en_US "Miller Consulting"; en_US "Cline, Flores and Rosales"; en_US "Huawei"; en_US "Rodriguez Ltd"; en_US "Cruz Group" |
| ORG cased: partial span | 67 | en_US "Rivera and Sons"; en_US "Reed Ltd"; en_US "Rodriguez Consulting"; fr_CA "Leclerc Health"; en_CA "Miller Group"; en_CA "Carter Ltd" |
| PERSON cased: partial span | 56 | en_US "Christie Osborne"; en_US "Jessica Solomon"; en_US "Ann Stephens"; en_GB "Duncan"; en_GB "Leigh Knowles"; en_GB "Terry" |
| PERSON cased: not found | 51 | en_US "Bradley Fields"; en_US "Amanda Cox"; en_GB "Ann Wells"; en_GB "Lynne King"; en_CA "Jessica Key"; en_CA "Christina Hill" |
| ORG lower-case: not found | 18 | en_US "mills inc"; en_US "king and sons"; en_GB "king llc"; en_CA "martinez llc"; en_CA "green ltd"; pt_BR "pastor" |
| ORG lower-case: partial span | 15 | en_US "patton studios llc"; en_GB "wallace studios"; fr_CA "fortin studios llc"; fr_CA "gosselin inc"; pt_BR "da mata"; en_SG "yeo health ltd" |
| ORG cased: below threshold | 12 | en_CA "Santander"; fr_CA "Vale"; pt_BR "Vale"; en_IN "Rai Logistics"; en_ZA "Vale"; it_IT "Nolcini-Polani e figli" |
| PERSON cased: other type | 10 | pt_BR "Cecília"; zh_CN "黄博"; en_SG "Noor"; es_ES "Felicidad"; es_ES "Encarnación"; es_ES "Blas Company" |
| ORG lower-case: below threshold | 4 | en_US "holt ltd"; en_GB "blake ltd"; en_GB "green and sons"; id_ID "pt widiastuti" |
| PERSON cased: below threshold | 4 | en_ZA "Noel"; es_ES "Montserrat"; fr_FR "Olivie"; ig_NG "Chizoba" |
| PERSON lower-case: partial span | 3 | en_GB "victor norman"; en_GB "kirsty mills"; en_NG "hope oyekan" |
| ORG cased: not found | 2 | fr_FR "Blondel"; th_TH "บริษัท เนื้อนุ่ม จำกัด" |
