# Hybrid name detection (P7.4)

Written by `npm run measure:names` (extension/scripts/measure-names.ts).
Model: the shipped interim model, masking threshold 0.40.
Prompts: 20 per template, names drawn from the stand-in word lists (seed 20261202), fictional.

## PERSON recall, model alone → model + name lists

"Masked" = a confirmed span (exact span / any overlap); "possible" = only a
span below the threshold or a dictionary "possible" overlaps it (not masked).

| Set | Cue | n | Exact before | Exact after | Overlap before | Overlap after | Possible only after |
|---|---|---|---|---|---|---|---|
| Chinese | cue | 60 | 0.0 | 95.0 | 0.0 | 100.0 | 0.0 |
| Chinese | no cue | 40 | 0.0 | 0.0 | 0.0 | 0.0 | 100.0 |
| Japanese | cue | 60 | 0.0 | 100.0 | 0.0 | 100.0 | 0.0 |
| Japanese | no cue | 40 | 0.0 | 0.0 | 0.0 | 0.0 | 100.0 |
| Korean | cue | 60 | 0.0 | 100.0 | 0.0 | 100.0 | 0.0 |
| Korean | no cue | 40 | 0.0 | 0.0 | 0.0 | 0.0 | 100.0 |
| Arabic | cue | 60 | 0.0 | 100.0 | 0.0 | 100.0 | 0.0 |
| Arabic | no cue | 40 | 0.0 | 0.0 | 0.0 | 0.0 | 100.0 |
| Russian | cue | 40 | 0.0 | 100.0 | 2.5 | 100.0 | 0.0 |
| Russian | no cue | 40 | 0.0 | 100.0 | 0.0 | 100.0 | 0.0 |
| Turkish | cue | 60 | 13.3 | 46.7 | 50.0 | 70.0 | 0.0 |
| Turkish | no cue | 40 | 2.5 | 2.5 | 42.5 | 42.5 | 0.0 |
| English lower case | cue | 60 | 21.7 | 100.0 | 50.0 | 100.0 | 0.0 |
| English lower case | no cue | 40 | 0.0 | 0.0 | 55.0 | 55.0 | 0.0 |

Example prompts: "孙丽萍在会议上提出了预算问题。"; "小倉竜也さん、資料を送ってください。"; "大塚めぐみが会議で予算について話した。"; "박현우 씨에게 계약서를 보내 주세요."; "두나연이 회의에서 예산을 설명했다."; "Лучезар Щербаков подписал договор."; "Boyan Aytekin Bey toplantıya geldi."; "Benli Asil raporu gönderdi.".

## False positives of the name lists (dictionary alone)

| Text | Sentences | Confirmed spans per 1,000 | Possible spans per 1,000 |
|---|---|---|---|
| CoNLL-2003 test, as written (spans over no real person) | 3453 | 0.0 | 0.0 |
| CoNLL-2003 test, lower-cased (spans over no real person) | 3453 | 0.0 | 0.0 |
| Tatoeba cmn (all spans; some are real names) | 5000 | 2.0 | 1.8 |
| Tatoeba jpn (all spans; some are real names) | 5000 | 7.8 | 1.4 |
| Tatoeba kor (all spans; some are real names) | 5000 | 0.6 | 11.4 |
| Tatoeba ara (all spans; some are real names) | 5000 | 0.0 | 0.4 |
| Tatoeba rus (all spans; some are real names) | 5000 | 1.0 | 0.0 |
| Tatoeba tur (all spans; some are real names) | 5000 | 0.4 | 0.0 |

Sentences from Tatoeba (https://tatoeba.org), CC BY 2.0 FR; evaluation only,
not committed (ml/calibration/tatoeba-sources.json). CoNLL-2003: local copy,
research use only (ml/convert/release/MODEL_CARD.md).
