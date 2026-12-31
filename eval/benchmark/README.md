# Detection benchmark (P13)

PromptVeil's shipped detector against Microsoft Presidio and LLM Guard's
Anonymize scanner, each pinned and with its default settings, on the same
inputs byte for byte. Results, tables and figures: `../results/benchmark/`.

## Inputs

`build_inputs.py` writes `out/inputs/` (not committed):

| Set | Prompts | What |
|---|---|---|
| eval | 1,680 | the evaluation split of `../dataset` (14 regions, 120 each; never trained on) |
| probe | 354 | the benchmark's own probe set (`probe.py`): ordinary words that are names, sign-offs, "Mark the date" openings, name-free Chinese, Arabic, Hindi and Thai prompts, and named controls; its templates share no skeleton and no 8-word (10-letter in unspaced scripts) run with any dataset template, its names come from the evaluation share |
| conll | 3,453 | CoNLL-2003 English test (PERSON and ORG scored; research use only, never committed) |
| crypto | 24 | published crypto address examples (BIP-173, EIP-55, Bitcoin wiki) in the benchmark's own templates, since the evaluation split holds none |

## Tools

- **PromptVeil**: `extension/scripts/benchmark-promptveil.ts`, the
  extension's own detection module (rules, country packs, ner-p12-3 with
  its calibrated and per-script thresholds through onnxruntime-node, name
  lists, public names) and the pipeline's masking rule, every prompt a
  Send in a fresh conversation with default settings (home region: the
  prompt's country, as the browser locale would set it; `--home none` as a
  sensitivity run).
- **Presidio** (`run_presidio.py`): `AnalyzerEngine()` defaults (spaCy
  `en_core_web_lg`), every result; `presidio@0.5` keeps results scoring
  at least 0.5.
- **LLM Guard** (`run_llmguard.py`): `Anonymize(Vault())` defaults; spans
  recovered from the sanitised prompt and the vault.

Versions, model hashes and the machine are recorded in each tool's
`meta.json` and in the kernel's `environment.json`.

## Scoring

`score.py`: types mapped to 13 classes (person, organisation,
address/location, email, phone, card, IBAN/bank, IP, crypto, date of birth,
national ID, passport, secret); exact-span and overlap matching;
precision, recall and F1 micro-averaged per type, per region and overall;
95% percentile bootstrap intervals over prompts (1,000 resamples, paired
across tools); false alarms per 100 probe prompts; latency per prompt.
Well-known public names and unlabelled cities are set aside in the
headline figures (`--with-public` counts public names as gold).

## Reproduce

```sh
# once
py -3.14 -m venv .venv
.venv/Scripts/python -m pip install --only-binary=:all: -r requirements.txt
.venv/Scripts/python -X utf8 -m unittest -v test_score

# 1. inputs (the dataset first: ../dataset/README.md)
.venv/Scripts/python -X utf8 build_inputs.py --conll <conll2003.zip>

# 2. PromptVeil on this machine (extension/: npm ci, npm run models:fetch)
node scripts/benchmark-promptveil.ts
node scripts/benchmark-promptveil.ts --home none

# 3. Kaggle (CPU): Presidio, LLM Guard and PromptVeil on one machine;
#    the kernel clones the pushed commit, rebuilds the inputs and stops
#    unless their SHA-256 match out/inputs/inputs.json
../../ml/train/.venv/Scripts/python -I push.py kernel
../../ml/train/.venv/Scripts/python -I push.py status
../../ml/train/.venv/Scripts/python -I push.py output

# 4. tables and figures
.venv/Scripts/python -X utf8 score.py
.venv/Scripts/python -X utf8 score.py --with-public
.venv/Scripts/python -X utf8 figures.py
```

The CoNLL-2003 archive is the shared task copy
(`https://data.deepai.org/conll2003.zip`, SHA-256
`96a104d174ddae7558bab603f19382c5fe02ff1da5c077a7f3ce2ced1578a2c3`).
