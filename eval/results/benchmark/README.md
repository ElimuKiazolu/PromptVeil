# Detection benchmark results (P13, 1 Jan 2027)

PromptVeil 1.0.1 (rules + ner-p12-3 with its calibrated and per-script
thresholds, through the extension's own code), Microsoft Presidio 2.2.366
and LLM Guard 0.3.10 (Anonymize), each at its default settings, on the same
inputs byte for byte. Method, inputs and how to reproduce:
[`eval/benchmark/README.md`](../../benchmark/README.md). All figures are
percentages with 95% bootstrap intervals (1,000 resamples over prompts,
paired across tools).

## Files

- `tables.md` and the CSV files: overall, per type, per region, national ID
  formats, coverage, probe-set false alarms, latency. `*-with-public`: the
  same with well-known public names scored as gold values (headline: set
  aside, since PromptVeil keeps them by design).
- `results.json`: every number, the tools' versions, recognisers and
  default entity lists, the Kaggle machine's packages and model hashes,
  and the input hashes.
- `f1-by-region-exact` and `-overlap` (PNG, SVG): F1 per region on the
  evaluation split, every type, with intervals.
- `coverage-heatmap` (PNG, SVG): overlap recall per type and tool; types a
  tool's default configuration cannot detect are marked.

## Headline (evaluation split, 1,680 prompts, 14 regions, every type)

| Tool | Exact F1 | Overlap F1 |
|---|---|---|
| PromptVeil | 89.9 (89.0–90.8) | 93.8 (93.2–94.5) |
| Presidio | 52.5 (51.4–53.8) | 60.0 (58.9–61.1) |
| LLM Guard | 32.1 (30.6–33.4) | 71.0 (69.8–72.1) |

With public names scored as gold (exact / overlap F1): PromptVeil 88.1 /
92.0 (its recall drops where it keeps public figures), Presidio 53.0 /
60.2, LLM Guard 31.4 / 70.4.

Other sets: the probe set (354 prompts) PromptVeil 91.2 exact F1, Presidio
44.4, LLM Guard 47.1; false alarms per 100 probe prompts 4.5 (2.3–7.1),
34.5 (28.8–40.1) and 9.6 (4.8–14.7). CoNLL-2003 test, PERSON and ORG:
PromptVeil 73.1 at its defaults, 86.6 with "Leave well-known public names
unmasked" switched off (news text is full of public figures and
organisations), Presidio 50.4, LLM Guard 11.8 (overlap 51.1). Crypto
supplement (24 published examples): 100, 66.7, 18.5 (overlap 93.3).

## Coverage at default settings

Types the tool cannot detect at all: Presidio has no organisation and no
secret recogniser in its default configuration (spaCy's ORG label is
ignored by default) and recognises 2 of the 13 national ID formats tested
(US SSN, UK NHS); LLM Guard detects no organisation, address, date of birth
or secret by default and 1 national ID format (US SSN). PromptVeil covers
every type; its weak spots are exact address boundaries (exact F1 52.1,
overlap 76.8), South African ID numbers (7 of 16 found) and name-free
native-script prompts (11 of 60 with a false alarm; Devanagari is the known
limit of ner-p12-3).

## Notes for the paper

- Same hardware: all latency rows are from one Kaggle CPU machine (Intel
  Xeon @ 2.20 GHz, 4 threads). PromptVeil runs its model on one WASM thread
  as the extension does (median 157 ms per evaluation prompt, rules and
  name lists included), Presidio 11 ms, LLM Guard 232 ms.
- PromptVeil's model runs on onnxruntime-web (WASM), the runtime the
  extension ships, so its spans do not depend on the processor: two
  Kaggle runs gave identical spans on all 1,680 evaluation prompts. The
  native onnxruntime-node backend does not have that property: on the
  Xeon it changed the spans of 491 evaluation prompts, against 28 on the
  development PC, through its int8 kernels. A WASM run on a different
  machine (Intel Core i7-13620H, Windows 11) gave spans identical to the
  Kaggle run on all 5,511 prompts of the four sets (median 244 ms per
  evaluation prompt there; latency is compared only on the one machine).
- The home region (from the browser locale) changed no span on any set.
- Presidio's DATE_TIME results are scored as dates of birth: it finds every
  date of birth (recall 100) but also every other date ("Friday"), hence
  its F1 of 21.8 there. LLM Guard's exact-span scores are low because it
  often splits a value (a full name, an address) into several pieces;
  overlap matching credits those.
