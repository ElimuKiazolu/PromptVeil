# NER threshold calibration and regional coverage

Model `promptveil-ner-interim-1` (onnxruntime-node (CPU), same weights and decoding as the extension), run by `node scripts/calibrate-ner.ts` in `extension/` on 13th Gen Intel(R) Core(TM) i7-13620H (55 s). Entity level, exact span and type; "overlap R" counts a value as found when a span of its type overlaps it (it would be partly masked). Span score = mean of its words' probabilities, as the extension computes it; one sentence at a time.

"Stray P" counts as wrong only spans that overlap no real name or organisation (a span over ordinary words, which garbles the prompt or blocks a save); a span cut too short or too long, or of the other type, still masks a real value and counts as right there.

Choice: among thresholds whose stray precision is at least 85.0 % on both sets, those whose recall (PERSON and ORG together, exact and overlap) is within 0.5 points of the best on the multi-region set; of these the highest: **0.40**. "Possible" band (shown in Review, P9, never masked automatically): scores from **0.30** up to it, the lowest bound at which spans in the band are still at least 50.0 % stray-precise on both sets.

## Multi-region prompt set (fictional, generated at run time)

1500 prompts, 25 locales, 10 per template (CV, email, support ticket, reference letter, meeting notes, lower-case chat message); names and organisations from the stand-in word lists, seed 20261130.

| Threshold | PERSON P | PERSON R | PERSON F1 | ORG P | ORG R | ORG F1 | All P | All R | All F1 | All overlap R | All stray P |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.30 | 86.6 | 64.0 | 73.6 | 64.6 | 63.9 | 64.3 | 76.8 | 64.0 | 69.8 | 74.5 | 98.6 |
| 0.35 | 86.7 | 64.0 | 73.6 | 64.8 | 63.9 | 64.3 | 76.9 | 64.0 | 69.8 | 74.5 | 98.6 |
| 0.40 ◀ | 86.8 | 64.0 | 73.7 | 65.1 | 63.9 | 64.5 | 77.2 | 64.0 | 70.0 | 74.3 | 98.6 |
| 0.45 | 87.0 | 64.0 | 73.7 | 65.4 | 63.9 | 64.7 | 77.4 | 64.0 | 70.0 | 74.0 | 98.6 |
| 0.50 | 87.3 | 64.0 | 73.8 | 66.3 | 63.9 | 65.1 | 78.0 | 63.9 | 70.3 | 73.6 | 98.7 |
| 0.55 | 88.2 | 63.9 | 74.1 | 67.2 | 63.8 | 65.5 | 79.0 | 63.9 | 70.6 | 72.8 | 98.8 |
| 0.60 | 89.7 | 63.8 | 74.5 | 68.6 | 63.7 | 66.1 | 80.4 | 63.8 | 71.1 | 71.8 | 98.9 |
| 0.65 | 90.6 | 63.5 | 74.7 | 69.7 | 63.5 | 66.4 | 81.5 | 63.5 | 71.3 | 70.9 | 99.0 |
| 0.70 | 92.0 | 63.0 | 74.8 | 71.0 | 62.9 | 66.7 | 82.8 | 63.0 | 71.6 | 69.6 | 99.2 |
| 0.75 | 92.9 | 62.2 | 74.5 | 72.8 | 62.1 | 67.0 | 84.2 | 62.2 | 71.5 | 68.1 | 99.3 |
| 0.80 | 93.7 | 61.1 | 74.0 | 75.5 | 61.6 | 67.9 | 85.9 | 61.3 | 71.6 | 66.3 | 99.3 |
| 0.85 | 94.9 | 59.8 | 73.4 | 77.0 | 60.9 | 68.0 | 87.3 | 60.2 | 71.3 | 64.5 | 99.5 |
| 0.90 | 96.1 | 57.6 | 72.0 | 80.3 | 60.0 | 68.7 | 89.3 | 58.5 | 70.7 | 62.1 | 99.6 |

Cased prompts only:

| Threshold | PERSON P | PERSON R | PERSON F1 | ORG P | ORG R | ORG F1 | All P | All R | All F1 | All overlap R | All stray P |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.30 | 89.2 | 70.4 | 78.7 | 66.1 | 76.7 | 71.0 | 78.8 | 72.6 | 75.6 | 82.3 | 98.6 |
| 0.35 | 89.2 | 70.4 | 78.7 | 66.3 | 76.7 | 71.1 | 78.9 | 72.6 | 75.6 | 82.3 | 98.6 |
| 0.40 ◀ | 89.4 | 70.4 | 78.7 | 66.6 | 76.7 | 71.3 | 79.2 | 72.6 | 75.8 | 82.0 | 98.6 |
| 0.45 | 89.6 | 70.3 | 78.8 | 67.0 | 76.7 | 71.5 | 79.5 | 72.6 | 75.9 | 81.7 | 98.6 |
| 0.50 | 89.7 | 70.3 | 78.8 | 67.7 | 76.6 | 71.9 | 79.9 | 72.6 | 76.1 | 81.5 | 98.6 |
| 0.55 | 90.5 | 70.3 | 79.1 | 68.7 | 76.6 | 72.4 | 80.8 | 72.5 | 76.4 | 80.8 | 98.7 |
| 0.60 | 91.5 | 70.2 | 79.4 | 69.8 | 76.5 | 73.0 | 81.9 | 72.4 | 76.9 | 80.1 | 98.8 |
| 0.65 | 92.4 | 69.9 | 79.6 | 70.7 | 76.2 | 73.3 | 82.8 | 72.1 | 77.1 | 79.2 | 99.0 |
| 0.70 | 93.3 | 69.6 | 79.7 | 71.9 | 75.5 | 73.7 | 83.9 | 71.7 | 77.3 | 78.1 | 99.1 |
| 0.75 | 94.0 | 68.7 | 79.4 | 73.6 | 74.6 | 74.1 | 85.1 | 70.8 | 77.3 | 76.6 | 99.2 |
| 0.80 | 94.8 | 67.6 | 78.9 | 76.1 | 73.9 | 75.0 | 86.7 | 69.9 | 77.4 | 74.9 | 99.3 |
| 0.85 | 95.8 | 66.3 | 78.4 | 77.5 | 73.0 | 75.2 | 87.9 | 68.7 | 77.1 | 73.1 | 99.5 |
| 0.90 | 96.8 | 63.9 | 77.0 | 80.7 | 72.0 | 76.1 | 89.9 | 66.8 | 76.6 | 70.4 | 99.6 |

Lower-case chat prompts only:

| Threshold | PERSON P | PERSON R | PERSON F1 | ORG P | ORG R | ORG F1 | All P | All R | All F1 | All overlap R | All stray P |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.30 | 23.6 | 6.8 | 10.6 | 0.0 | 0.0 | 0.0 | 16.0 | 3.4 | 5.6 | 19.8 | 100.0 |
| 0.35 | 23.6 | 6.8 | 10.6 | 0.0 | 0.0 | 0.0 | 16.0 | 3.4 | 5.6 | 19.8 | 100.0 |
| 0.40 ◀ | 23.6 | 6.8 | 10.6 | 0.0 | 0.0 | 0.0 | 16.0 | 3.4 | 5.6 | 19.8 | 100.0 |
| 0.45 | 23.6 | 6.8 | 10.6 | 0.0 | 0.0 | 0.0 | 16.0 | 3.4 | 5.6 | 19.8 | 100.0 |
| 0.50 | 24.6 | 6.8 | 10.7 | 0.0 | 0.0 | 0.0 | 17.2 | 3.4 | 5.7 | 18.4 | 100.0 |
| 0.55 | 25.4 | 6.4 | 10.2 | 0.0 | 0.0 | 0.0 | 17.2 | 3.2 | 5.4 | 17.2 | 100.0 |
| 0.60 | 29.4 | 6.0 | 10.0 | 0.0 | 0.0 | 0.0 | 20.0 | 3.0 | 5.2 | 14.0 | 100.0 |
| 0.65 | 28.6 | 5.6 | 9.4 | 0.0 | 0.0 | 0.0 | 20.3 | 2.8 | 4.9 | 12.8 | 100.0 |
| 0.70 | 29.7 | 4.4 | 7.7 | 0.0 | 0.0 | 0.0 | 20.8 | 2.2 | 4.0 | 10.0 | 100.0 |
| 0.75 | 31.0 | 3.6 | 6.5 | 0.0 | 0.0 | 0.0 | 20.9 | 1.8 | 3.3 | 8.2 | 100.0 |
| 0.80 | 28.0 | 2.8 | 5.1 | 0.0 | 0.0 | 0.0 | 20.6 | 1.4 | 2.6 | 6.4 | 100.0 |
| 0.85 | 22.2 | 1.6 | 3.0 | 0.0 | 0.0 | 0.0 | 16.0 | 0.8 | 1.5 | 4.6 | 100.0 |
| 0.90 | 21.4 | 1.2 | 2.3 | 0.0 | 0.0 | 0.0 | 15.0 | 0.6 | 1.1 | 4.0 | 100.0 |

## CoNLL-2003 English test (3453 sentences, local copy, research use only)

| Threshold | PERSON P | PERSON R | PERSON F1 | ORG P | ORG R | ORG F1 | All P | All R | All F1 | All overlap R | All stray P |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.30 | 88.0 | 91.1 | 89.5 | 80.5 | 82.9 | 81.7 | 84.2 | 86.9 | 85.5 | 91.7 | 94.0 |
| 0.35 | 88.1 | 91.1 | 89.6 | 80.5 | 82.9 | 81.7 | 84.3 | 86.9 | 85.6 | 91.7 | 94.0 |
| 0.40 ◀ | 88.2 | 91.1 | 89.6 | 80.6 | 82.8 | 81.7 | 84.4 | 86.9 | 85.6 | 91.6 | 94.0 |
| 0.45 | 88.3 | 90.8 | 89.5 | 80.9 | 82.7 | 81.8 | 84.6 | 86.7 | 85.6 | 91.3 | 94.1 |
| 0.50 | 88.6 | 90.8 | 89.7 | 81.4 | 82.7 | 82.0 | 85.0 | 86.7 | 85.8 | 91.3 | 94.5 |
| 0.55 | 88.6 | 90.5 | 89.6 | 81.8 | 82.5 | 82.2 | 85.2 | 86.5 | 85.8 | 91.1 | 94.7 |
| 0.60 | 88.9 | 90.5 | 89.7 | 82.4 | 82.2 | 82.3 | 85.6 | 86.3 | 86.0 | 90.9 | 94.9 |
| 0.65 | 89.4 | 90.3 | 89.8 | 83.0 | 81.4 | 82.2 | 86.2 | 85.8 | 86.0 | 90.3 | 95.1 |
| 0.70 | 89.5 | 90.1 | 89.8 | 83.9 | 80.7 | 82.3 | 86.7 | 85.4 | 86.0 | 89.8 | 95.5 |
| 0.75 | 90.4 | 89.9 | 90.1 | 84.7 | 80.1 | 82.4 | 87.6 | 84.9 | 86.2 | 89.1 | 95.8 |
| 0.80 | 90.4 | 89.4 | 89.9 | 85.7 | 79.3 | 82.4 | 88.1 | 84.3 | 86.2 | 88.3 | 96.1 |
| 0.85 | 90.8 | 89.3 | 90.0 | 86.9 | 77.9 | 82.2 | 88.9 | 83.5 | 86.1 | 87.4 | 96.7 |
| 0.90 | 91.2 | 88.6 | 89.8 | 88.1 | 76.3 | 81.8 | 89.7 | 82.4 | 85.9 | 86.1 | 97.2 |

## Coverage by locale at 0.40 (cased prompts; lower-case PERSON separately)

| Locale | PERSON R | PERSON overlap R | ORG R | ORG overlap R | lower-case PERSON R |
| --- | ---: | ---: | ---: | ---: | ---: |
| ar | 0.0 | 12.2 | 56.0 | 82.0 | 0.0 |
| de | 94.4 | 97.8 | 100.0 | 100.0 | 0.0 |
| en_AU | 97.8 | 100.0 | 86.0 | 100.0 | 0.0 |
| en_CA | 95.6 | 97.8 | 96.0 | 100.0 | 0.0 |
| en_GB | 90.0 | 95.6 | 98.0 | 100.0 | 0.0 |
| en_IN | 84.4 | 94.4 | 96.0 | 98.0 | 0.0 |
| en_NG | 75.6 | 80.0 | 94.0 | 98.0 | 30.0 |
| en_SG | 93.3 | 94.4 | 98.0 | 98.0 | 0.0 |
| en_US | 95.6 | 97.8 | 96.0 | 100.0 | 0.0 |
| en_ZA | 95.6 | 98.9 | 98.0 | 100.0 | 0.0 |
| es | 80.0 | 87.8 | 82.0 | 100.0 | 10.0 |
| es_MX | 81.1 | 91.1 | 74.0 | 100.0 | 10.0 |
| fr | 91.1 | 92.2 | 98.0 | 98.0 | 0.0 |
| id_ID | 86.7 | 92.2 | 64.0 | 100.0 | 0.0 |
| it | 78.9 | 87.8 | 78.0 | 100.0 | 10.0 |
| ja | 0.0 | 0.0 | 6.0 | 52.0 | 0.0 |
| ko | 0.0 | 0.0 | 16.0 | 66.0 | 0.0 |
| nl | 88.9 | 94.4 | 96.0 | 98.0 | 0.0 |
| pl | 83.3 | 90.0 | 46.0 | 100.0 | 10.0 |
| pt_BR | 82.2 | 87.8 | 88.0 | 100.0 | 20.0 |
| ru | 27.8 | 58.9 | 56.0 | 78.0 | 0.0 |
| sv | 96.7 | 97.8 | 98.0 | 100.0 | 30.0 |
| tr | 52.2 | 64.4 | 98.0 | 100.0 | 50.0 |
| zh_CN | 0.0 | 1.1 | 8.0 | 48.0 | 0.0 |
| zh_Latn | 87.8 | 93.3 | 92.0 | 92.0 | 0.0 |

## Misses at 0.40

| Kind | Count | Fictional examples |
| --- | ---: | --- |
| PERSON cased: not found | 381 | ar "طارق المحجوب"; ar "جاسر المحجوب"; ar "سامر بودوارة"; ar "مصعب الصفار"; ar "سريج السقاط"; ar "علوي زروق" |
| PERSON cased: other type | 237 | de "Ela Weis"; de "Niels Stahl"; de "Hanno Emert"; de "Diego Elss"; en_AU "Poppy Tremblay"; en_AU "Lauren Huel" |
| ORG lower-case: not found | 214 | ar "القلشاني pharma"; ar "العنابي systems"; ar "الطويل consulting"; ar "عنون textiles"; ar "النابلي textiles"; ar "بنسلامة logistics" |
| ORG cased: partial span | 196 | ar "الكراي Consulting"; ar "القلال Pharma"; ar "شقرون Partners"; ar "القلشاني Foods"; ar "القلال Media"; ar "القلال Pharma" |
| PERSON lower-case: not found | 185 | ar "سمير الصغير"; ar "رمزي العلايمي"; ar "قيس همدان"; ar "عنود العلايمي"; ar "راغب بوهاها"; ar "فتاح شنيق" |
| ORG cased: not found | 84 | ar "هذيل Consulting"; ar "جاوحدو Consulting"; ar "الوحيشي Partners"; ar "الكافي Consulting"; ar "النابلي Logistics"; ar "الرصاع Partners" |
| PERSON lower-case: partial span | 48 | ar "خالد النفير"; ar "عمر الشيباني"; ar "إياس المولدي"; de "luk heidelmann"; de "friedrich schott"; de "azra richter" |
| PERSON cased: partial span | 46 | ar "صقر العطار"; ar "ليث العنابي"; ar "فخري الخليفي"; ar "مهند فقوسة"; ar "مروان خنفير"; ar "فهمي عطالله" |
| ORG lower-case: partial span | 34 | en_AU "smitham logistics brothers"; en_CA "okuneva consulting"; en_NG "segunmaru consulting plc"; en_NG "gbadamosi consulting plc"; en_SG "kwek logistics plc"; en_SG "koh consulting plc" |
| ORG cased: below threshold | 9 | ko "국 Media"; ko "이 Systems 한국"; ru "Зимина Foods ПАО"; zh_CN "段 Engineering"; zh_CN "申屠 Partners"; zh_CN "蓝 Engineering 有限责任公司" |
| PERSON cased: below threshold | 3 | ru "Адриан Сазонов"; ru "Эраст Васильев"; ru "Андрон Емельянова" |
| ORG lower-case: other type | 2 | en_AU "king textiles"; sv "löfgren consulting" |
| ORG cased: other type | 2 | zh_Latn "Liao Pharma"; zh_Latn "Qi Pharma" |
