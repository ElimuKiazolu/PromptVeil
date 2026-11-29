# PromptVeil interim NER model (ner-interim-1)

On-device named-entity recognition for PromptVeil, a browser extension that
replaces personal data in prompts with stand-ins before they are sent.

## What it is

- Base model: [dslim/distilbert-NER](https://huggingface.co/dslim/distilbert-NER),
  revision `dfa2838a127384aabb82ed7719e16dab84c42a2a` (Apache-2.0), a
  DistilBERT (66M parameters, cased) fine-tuned on CoNLL-2003 English.
- Conversion: ONNX export with Optimum (opset 14), then dynamic 8-bit
  quantisation with ONNX Runtime: MatMul weights int8 per output channel,
  embedding tables uint8. No retraining.
- Script: `ml/convert/convert.py` in the PromptVeil repository, with exact
  package versions in `ml/convert/requirements.txt`.
- Labels: `O`, `B-PER`, `I-PER`, `B-ORG`, `I-ORG`, `B-LOC`, `I-LOC`,
  `B-MISC`, `I-MISC`. Inputs `input_ids` and `attention_mask`, output
  `logits`; at most 512 tokens per input.

## Files

| File | Use |
| --- | --- |
| `model_quantized.onnx` | The int8 model (Transformers.js "q8" name) |
| `config.json` | Model configuration and label names |
| `tokenizer.json`, `tokenizer_config.json`, `special_tokens_map.json` | WordPiece tokenizer |
| `LICENSE` | Apache License 2.0 |
| `NOTICE` | Attribution and the changes made |
| `MODEL_CARD.md` | This file |

## Intended use and limits

PromptVeil runs the model locally (ONNX Runtime Web, in the extension) to
find names of people and organisations in English prompts. Place names are
used only as hints; they are never masked on their own.

Limits inherited from the base model: trained on news text from 1996–1997
(CoNLL-2003), English only, and weaker on names from regions and writing
styles that corpus rarely covers. It is an interim model: PromptVeil plans
to replace it with its own distilled model.

## Quantisation check

`convert.py` compares the int8 model with the fp32 export on fixed fictional
sentences and fails if any word label the fp32 model gives with confidence
0.6 or more (the masking threshold) changes, or if fewer than 98 % of token
labels agree. The figures of the published build are in the release notes.
