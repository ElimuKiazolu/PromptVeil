# NER threshold calibration and regional coverage

Model `promptveil-ner-interim-1` (onnxruntime-node (CPU), same weights and decoding as the extension), run by `node scripts/calibrate-ner.ts --model promptveil-ner-interim-1` in `extension/` on 13th Gen Intel(R) Core(TM) i7-13620H (34 s). Entity level, exact span and type; "overlap R" counts a value as found when a span of its type overlaps it (it would be partly masked). Span score = mean of its words' probabilities, as the extension computes it; one sentence at a time.

"Stray P" counts as wrong only spans that overlap no real name or organisation (a span over ordinary words, which garbles the prompt or blocks a save); a span cut too short or too long, or of the other type, still masks a real value and counts as right there.

Choice: among thresholds whose stray precision is at least 85.0 % on both sets, those whose recall (PERSON and ORG together, exact and overlap) is within 0.5 points of the best on the multi-region validation split; of these the highest: **0.40**. "Possible" band (shown in Review, P9, never masked automatically): scores from **0.40** up to it, the lowest bound at which spans in the band are still at least 50.0 % stray-precise on both sets.

## Multi-region validation split (fictional, eval/dataset)

2800 prompts, 26 locales: the generated dataset's validation split (its own templates and name words; see eval/dataset/DATA-CARD.md). Calibration never reads the evaluation split.

| Threshold | PERSON P | PERSON R | PERSON F1 | ORG P | ORG R | ORG F1 | All P | All R | All F1 | All overlap R | All stray P |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.20 | 79.2 | 74.7 | 76.9 | 57.3 | 67.1 | 61.8 | 69.6 | 71.8 | 70.7 | 80.0 | 88.4 |
| 0.25 | 79.2 | 74.7 | 76.9 | 57.3 | 67.1 | 61.8 | 69.6 | 71.8 | 70.7 | 80.0 | 88.4 |
| 0.30 | 79.3 | 74.7 | 76.9 | 57.3 | 67.1 | 61.8 | 69.6 | 71.8 | 70.7 | 80.0 | 88.4 |
| 0.35 | 79.3 | 74.5 | 76.8 | 57.6 | 67.1 | 62.0 | 69.8 | 71.6 | 70.7 | 79.8 | 88.5 |
| 0.40 ◀ | 79.4 | 74.3 | 76.8 | 58.4 | 67.1 | 62.4 | 70.3 | 71.5 | 70.9 | 79.6 | 88.8 |
| 0.45 | 79.7 | 74.2 | 76.8 | 59.6 | 67.1 | 63.1 | 71.0 | 71.5 | 71.2 | 79.4 | 89.3 |
| 0.50 | 80.2 | 73.9 | 76.9 | 60.9 | 66.9 | 63.8 | 71.9 | 71.2 | 71.6 | 79.0 | 90.0 |
| 0.55 | 81.0 | 73.6 | 77.1 | 63.2 | 66.7 | 64.9 | 73.5 | 70.9 | 72.2 | 78.3 | 90.8 |
| 0.60 | 82.0 | 73.4 | 77.4 | 65.2 | 66.2 | 65.7 | 75.0 | 70.6 | 72.8 | 77.7 | 91.6 |
| 0.65 | 83.1 | 72.8 | 77.6 | 67.1 | 66.0 | 66.6 | 76.5 | 70.2 | 73.2 | 77.0 | 92.5 |
| 0.70 | 84.2 | 72.0 | 77.6 | 69.4 | 65.7 | 67.5 | 78.2 | 69.5 | 73.6 | 75.8 | 93.1 |
| 0.75 | 85.5 | 71.2 | 77.7 | 72.4 | 65.1 | 68.6 | 80.2 | 68.8 | 74.1 | 74.4 | 93.9 |
| 0.80 | 87.4 | 70.1 | 77.8 | 74.7 | 63.9 | 68.9 | 82.3 | 67.7 | 74.3 | 72.7 | 94.7 |
| 0.85 | 88.4 | 68.5 | 77.2 | 77.0 | 62.1 | 68.8 | 83.9 | 66.0 | 73.9 | 70.5 | 95.2 |
| 0.90 | 90.2 | 66.8 | 76.8 | 79.8 | 58.7 | 67.7 | 86.2 | 63.7 | 73.3 | 67.3 | 95.9 |

Cased prompts only:

| Threshold | PERSON P | PERSON R | PERSON F1 | ORG P | ORG R | ORG F1 | All P | All R | All F1 | All overlap R | All stray P |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.20 | 79.7 | 78.8 | 79.2 | 57.4 | 70.3 | 63.2 | 69.9 | 75.5 | 72.6 | 83.7 | 88.3 |
| 0.25 | 79.7 | 78.8 | 79.2 | 57.4 | 70.3 | 63.2 | 69.9 | 75.5 | 72.6 | 83.7 | 88.3 |
| 0.30 | 79.8 | 78.8 | 79.3 | 57.4 | 70.3 | 63.2 | 69.9 | 75.5 | 72.6 | 83.7 | 88.3 |
| 0.35 | 79.8 | 78.5 | 79.2 | 57.7 | 70.3 | 63.4 | 70.1 | 75.3 | 72.6 | 83.5 | 88.4 |
| 0.40 ◀ | 79.9 | 78.4 | 79.1 | 58.4 | 70.3 | 63.8 | 70.5 | 75.2 | 72.8 | 83.3 | 88.7 |
| 0.45 | 80.2 | 78.2 | 79.2 | 59.7 | 70.3 | 64.5 | 71.3 | 75.1 | 73.2 | 83.1 | 89.2 |
| 0.50 | 80.7 | 77.9 | 79.3 | 61.0 | 70.1 | 65.2 | 72.2 | 74.9 | 73.5 | 82.7 | 89.9 |
| 0.55 | 81.4 | 77.6 | 79.5 | 63.3 | 70.0 | 66.4 | 73.7 | 74.6 | 74.2 | 82.0 | 90.7 |
| 0.60 | 82.4 | 77.4 | 79.8 | 65.3 | 69.4 | 67.3 | 75.2 | 74.3 | 74.8 | 81.4 | 91.5 |
| 0.65 | 83.5 | 76.8 | 80.0 | 67.1 | 69.2 | 68.2 | 76.7 | 73.8 | 75.2 | 80.7 | 92.4 |
| 0.70 | 84.6 | 76.0 | 80.0 | 69.5 | 68.9 | 69.2 | 78.4 | 73.2 | 75.7 | 79.6 | 93.0 |
| 0.75 | 85.8 | 75.1 | 80.1 | 72.5 | 68.3 | 70.3 | 80.4 | 72.5 | 76.2 | 78.1 | 93.9 |
| 0.80 | 87.7 | 74.1 | 80.3 | 74.8 | 67.1 | 70.7 | 82.5 | 71.3 | 76.5 | 76.3 | 94.7 |
| 0.85 | 88.8 | 72.6 | 79.9 | 77.0 | 65.2 | 70.6 | 84.1 | 69.7 | 76.2 | 74.2 | 95.2 |
| 0.90 | 90.4 | 70.9 | 79.5 | 79.9 | 61.6 | 69.6 | 86.4 | 67.3 | 75.7 | 71.0 | 95.8 |

Lower-case chat prompts only:

| Threshold | PERSON P | PERSON R | PERSON F1 | ORG P | ORG R | ORG F1 | All P | All R | All F1 | All overlap R | All stray P |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.20 | 47.7 | 11.6 | 18.7 | 22.2 | 2.3 | 4.1 | 43.4 | 8.6 | 14.3 | 17.1 | 100.0 |
| 0.25 | 47.7 | 11.6 | 18.7 | 22.2 | 2.3 | 4.1 | 43.4 | 8.6 | 14.3 | 17.1 | 100.0 |
| 0.30 | 47.7 | 11.6 | 18.7 | 22.2 | 2.3 | 4.1 | 43.4 | 8.6 | 14.3 | 17.1 | 100.0 |
| 0.35 | 47.7 | 11.6 | 18.7 | 25.0 | 2.3 | 4.2 | 44.2 | 8.6 | 14.3 | 16.7 | 100.0 |
| 0.40 ◀ | 47.7 | 11.6 | 18.7 | 33.3 | 2.3 | 4.3 | 46.0 | 8.6 | 14.4 | 16.0 | 100.0 |
| 0.45 | 47.7 | 11.6 | 18.7 | 33.3 | 2.3 | 4.3 | 46.0 | 8.6 | 14.4 | 16.0 | 100.0 |
| 0.50 | 48.8 | 11.6 | 18.8 | 33.3 | 2.3 | 4.3 | 46.9 | 8.6 | 14.5 | 16.0 | 100.0 |
| 0.55 | 52.6 | 11.1 | 18.3 | 25.0 | 1.1 | 2.2 | 50.0 | 7.8 | 13.5 | 14.5 | 100.0 |
| 0.60 | 52.6 | 11.1 | 18.3 | 33.3 | 1.1 | 2.2 | 51.2 | 7.8 | 13.6 | 14.5 | 100.0 |
| 0.65 | 55.9 | 10.5 | 17.7 | 33.3 | 1.1 | 2.2 | 54.0 | 7.4 | 13.1 | 13.4 | 100.0 |
| 0.70 | 54.8 | 9.4 | 16.0 | 0.0 | 0.0 | 0.0 | 51.5 | 6.3 | 11.3 | 11.9 | 100.0 |
| 0.75 | 58.6 | 9.4 | 16.2 | 0.0 | 0.0 | 0.0 | 54.8 | 6.3 | 11.3 | 11.2 | 100.0 |
| 0.80 | 59.3 | 8.8 | 15.4 | 0.0 | 0.0 | 0.0 | 55.2 | 6.0 | 10.7 | 10.4 | 100.0 |
| 0.85 | 44.4 | 4.4 | 8.0 | 0.0 | 0.0 | 0.0 | 42.1 | 3.0 | 5.6 | 6.7 | 100.0 |
| 0.90 | 40.0 | 2.2 | 4.2 | 0.0 | 0.0 | 0.0 | 36.4 | 1.5 | 2.9 | 4.1 | 100.0 |

## CoNLL-2003 English valid (3250 sentences, local copy, research use only)

| Threshold | PERSON P | PERSON R | PERSON F1 | ORG P | ORG R | ORG F1 | All P | All R | All F1 | All overlap R | All stray P |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.20 | 85.3 | 91.4 | 88.3 | 83.5 | 86.1 | 84.8 | 84.6 | 89.2 | 86.8 | 95.6 | 96.5 |
| 0.25 | 85.3 | 91.4 | 88.3 | 83.5 | 86.1 | 84.8 | 84.6 | 89.2 | 86.8 | 95.6 | 96.5 |
| 0.30 | 85.3 | 91.4 | 88.3 | 83.5 | 86.1 | 84.8 | 84.6 | 89.2 | 86.8 | 95.6 | 96.5 |
| 0.35 | 85.3 | 91.3 | 88.2 | 83.7 | 86.1 | 84.9 | 84.7 | 89.1 | 86.8 | 95.6 | 96.6 |
| 0.40 ◀ | 85.4 | 91.3 | 88.3 | 83.8 | 86.1 | 84.9 | 84.7 | 89.1 | 86.9 | 95.6 | 96.7 |
| 0.45 | 85.6 | 91.3 | 88.4 | 84.0 | 86.1 | 85.0 | 85.0 | 89.1 | 87.0 | 95.5 | 96.9 |
| 0.50 | 85.8 | 91.2 | 88.4 | 84.1 | 86.0 | 85.0 | 85.1 | 89.0 | 87.0 | 95.4 | 96.9 |
| 0.55 | 86.0 | 91.0 | 88.5 | 84.8 | 85.8 | 85.3 | 85.5 | 88.8 | 87.1 | 95.1 | 97.1 |
| 0.60 | 86.2 | 90.9 | 88.5 | 85.3 | 85.5 | 85.4 | 85.8 | 88.6 | 87.2 | 94.8 | 97.3 |
| 0.65 | 86.3 | 90.7 | 88.4 | 86.1 | 85.0 | 85.5 | 86.2 | 88.3 | 87.2 | 94.4 | 97.6 |
| 0.70 | 86.6 | 90.6 | 88.5 | 86.9 | 84.6 | 85.7 | 86.7 | 88.1 | 87.4 | 94.2 | 97.8 |
| 0.75 | 86.7 | 90.4 | 88.5 | 88.0 | 84.0 | 85.9 | 87.2 | 87.7 | 87.5 | 93.8 | 98.1 |
| 0.80 | 86.9 | 90.3 | 88.6 | 88.5 | 83.4 | 85.9 | 87.6 | 87.4 | 87.5 | 93.3 | 98.3 |
| 0.85 | 87.1 | 89.5 | 88.3 | 89.9 | 82.6 | 86.1 | 88.2 | 86.6 | 87.4 | 92.2 | 98.5 |
| 0.90 | 87.2 | 88.7 | 87.9 | 91.3 | 80.5 | 85.5 | 88.8 | 85.2 | 87.0 | 90.4 | 98.7 |

## Coverage by locale at 0.40 (cased prompts; lower-case PERSON separately)

| Locale | PERSON R | PERSON overlap R | ORG R | ORG overlap R | lower-case PERSON R |
| --- | ---: | ---: | ---: | ---: | ---: |
| en_US | 90.0 | 95.5 | 84.3 | 92.9 | 7.1 |
| en_GB | 91.0 | 95.0 | 81.9 | 92.1 | 0.0 |
| en_CA | 94.2 | 97.1 | 77.0 | 89.7 | 0.0 |
| fr_CA | 82.5 | 87.3 | 82.5 | 95.0 | 20.0 |
| pt_BR | 84.5 | 89.5 | 56.7 | 74.8 | 7.1 |
| en_IN | 84.5 | 87.7 | 71.6 | 94.7 | 27.3 |
| hi_IN | 6.7 | 8.9 | 37.5 | 68.8 | 0.0 |
| zh_CN | 4.8 | 6.7 | 16.2 | 29.4 | 0.0 |
| zh_CN-pinyin | 78.1 | 86.7 | 82.8 | 90.6 | 0.0 |
| en_SG | 89.0 | 94.0 | 80.3 | 92.1 | 7.1 |
| zu_ZA | 57.5 | 63.0 | 81.4 | 90.7 | 50.0 |
| en_ZA | 92.9 | 93.7 | 91.7 | 96.4 | 10.0 |
| es_ES | 75.0 | 79.5 | 59.1 | 93.7 | 14.3 |
| it_IT | 84.5 | 89.5 | 72.4 | 89.8 | 14.3 |
| fr_FR | 91.0 | 93.5 | 68.5 | 73.2 | 14.3 |
| de_DE | 82.5 | 90.5 | 76.4 | 81.1 | 0.0 |
| en_NG | 91.4 | 91.4 | 85.2 | 96.3 | 0.0 |
| en_KE | 88.9 | 100.0 | 81.8 | 86.4 | 33.3 |
| ar_EG | 12.0 | 16.0 | 18.2 | 18.2 | 0.0 |
| yo_NG | 87.5 | 87.5 | 86.7 | 93.3 | 33.3 |
| ha_NG | 86.8 | 94.7 | 66.7 | 81.0 | 0.0 |
| tw_GH | 96.7 | 100.0 | 85.7 | 92.9 | 0.0 |
| ig_NG | 77.3 | 86.4 | 72.2 | 94.4 | 66.7 |
| th_TH | 3.2 | 3.2 | 9.1 | 12.1 | 0.0 |
| id_ID | 85.7 | 90.9 | 81.4 | 98.3 | 25.0 |
| vi_VN | 63.6 | 75.8 | 48.7 | 71.8 | 0.0 |

## Misses at 0.40

| Kind | Count | Fictional examples |
| --- | ---: | --- |
| PERSON cased: not found | 275 | en_US "Savannah"; en_US "April Bishop"; en_US "April"; en_GB "Ann Bradley"; en_GB "Holly King"; en_GB "April" |
| PERSON cased: other type | 234 | en_US "Hope"; en_US "Jessica Washington"; en_US "Hope"; en_US "Latoya"; en_US "Frederick Cline"; en_US "Hope" |
| ORG cased: partial span | 200 | en_US "Martinez-King"; en_US "Bishop Group"; en_US "Mills Family Office"; en_US "Fields Services"; en_US "Estrada-Anderson"; en_US "West-Morris" |
| ORG cased: other type | 191 | en_US "Apple"; en_US "Huawei"; en_US "Cline, Flores and Rosales"; en_US "Huawei"; en_US "Vale"; en_US "Huawei" |
| PERSON lower-case: not found | 143 | en_US "bradley buchanan"; en_US "dale"; en_US "ryan"; en_US "martha miller"; en_US "shannon reed"; en_US "natalie" |
| ORG cased: not found | 135 | en_US "Wells Consulting"; en_US "Carter Studios"; en_US "Rodriguez-Flores"; en_GB "Santander"; fr_CA "Goulet-Goulet"; pt_BR "Gonçalves" |
| PERSON cased: partial span | 86 | en_US "April Glover"; en_US "Phillip"; en_US "Jeffery"; en_US "Betty Reed"; en_US "Sharon Ryan"; en_US "Ashley Reynolds" |
| ORG lower-case: not found | 77 | en_US "martinez inc"; en_US "green group llc"; en_US "todd llc"; en_US "martinez ltd"; en_US "miller and sons"; en_US "cox inc" |
| PERSON lower-case: partial span | 17 | fr_CA "andré paquin"; pt_BR "mirella das neves"; pt_BR "eduarda lopes"; pt_BR "isabel monteiro"; en_IN "deepa patla"; en_SG "zhiyuan sin" |
| PERSON cased: below threshold | 14 | en_GB "Hope"; fr_CA "Reed"; pt_BR "Sofia"; pt_BR "Reed"; en_IN "Pearl"; zh_CN-pinyin "Gang Fang" |
| ORG cased: below threshold | 5 | pt_BR "da Mata - ME"; zh_CN "郭 & 黄"; en_SG "Chia & Chee"; it_IT "Tomasini e figli"; vi_VN "Hoàng Doanh nghiệp tư nhân" |
| ORG lower-case: below threshold | 3 | en_US "martinez & miller"; yo_NG "ilupeju group"; id_ID "zulkarnain & yuniar" |
| ORG lower-case: other type | 3 | en_GB "rahman-briggs"; yo_NG "olowokeere and sons"; en_NG "oshodi and sons" |
| ORG lower-case: partial span | 3 | pt_BR "alves & araújo"; es_ES "compañía del levante s.l.n.e"; de_DE "köster & holt" |
