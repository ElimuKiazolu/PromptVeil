# Multi-region prompt dataset

Labelled English chatbot prompts with names, organisations and addresses from
14 regions (the 12 country packs' regions plus Africa and Southeast Asia),
for evaluating and fine-tuning PromptVeil's name model (P12). The generated
files stay out of git; [DATA-CARD.md](DATA-CARD.md) records the counts, the
sources and licences, the split checks and the manifest hashes of the
default build.

## Build

```sh
py -3.14 -m venv .venv
.venv/Scripts/python -m pip install --only-binary=:all: -r requirements.txt
.venv/Scripts/python -X utf8 generate.py            # out/eval.jsonl, out/train.jsonl, out/manifest.json
.venv/Scripts/python -X utf8 -m unittest -v test_generate
```

Options: `--seed`, `--eval-per-region` (default 120), `--train-per-region`
(default 3000), `--out`, `--no-card`. The same seed with the pinned packages
gives the same bytes in any process (checked by the tests).

## Layout

- `promptgen/regions.py`: regions, locales and where their names,
  organisations and addresses come from.
- `promptgen/split.py`: the hash that puts every name word into one split.
- `promptgen/templates_eval.py`, `promptgen/templates_train.py`: the two
  template sets (no shared template).
- `promptgen/hard.py`: names that are ordinary words, organisations named
  after people, public figures.
- `promptgen/values.py`: rule-type values (published examples, or generated
  in memory).
- `promptgen/render.py`: slot filling, tokens and BIO tags.
- `generate.py`: the build, the invariant checks and the data card.
