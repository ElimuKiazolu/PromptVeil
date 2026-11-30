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

## Accuracy (CoNLL-2003 English test set)

Entity-level precision, recall and F1 in percent (exact span and type,
micro-averaged, conlleval / seqeval default scoring), argmax labels, each
word labelled by its first piece. 3,453 sentences, 46,435 words, 5,648
entities. Measured with `ml/convert/eval_conll.py` (onnxruntime 1.32.0, CPU)
and cross-checked with seqeval 1.2.2 (identical figures).

| Type | Entities | fp32 P | fp32 R | fp32 F1 | int8 P | int8 R | int8 F1 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| PER | 1,617 | 94.19 | 95.24 | 94.71 | 93.83 | 94.99 | 94.41 |
| ORG | 1,661 | 84.40 | 86.94 | 85.65 | 85.74 | 85.07 | 85.40 |
| LOC | 1,668 | 90.04 | 92.09 | 91.05 | 89.47 | 92.75 | 91.08 |
| MISC | 702 | 73.14 | 78.35 | 75.65 | 71.84 | 78.49 | 75.02 |
| Overall | 5,648 | 87.35 | 89.77 | 88.54 | 87.30 | 89.36 | 88.32 |

Quantisation costs 0.22 F1 points overall on the test set; 99.58 % of word
labels are the same in both models. On the validation set (3,250 sentences,
5,942 entities) overall F1 is 93.16 (fp32) and 92.85 (int8).

For comparison, the base model's card reports precision 92.02, recall 92.32
and F1 92.17 on its "evaluation set" without naming the split or the
scoring; these figures are closer to the validation split than to the test
split above.

Release gate: the int8 model's overall test F1 may be at most 0.5 points
below the fp32 export's (`eval_conll.py` fails otherwise). `convert.py` also
reports agreement with the fp32 export on 13 fixed fictional sentences:
98.66 % of tokens and 99.25 % of words; one word fp32 labels at exactly the
0.6 masking threshold changes from I-ORG to I-MISC.

### Evaluation data

CoNLL-2003 English (Tjong Kim Sang and De Meulder, 2003), the four-column
files as distributed at https://data.deepai.org/conll2003.zip (the source
used by the Hugging Face dataset `eriktks/conll2003`), SHA-256
`96a104d174ddae7558bab603f19382c5fe02ff1da5c077a7f3ce2ced1578a2c3`, retrieved
30 November 2026. The texts are Reuters news stories from the Reuters
Corpus (RCV1), copyright Reuters Ltd and/or Thomson Reuters; the shared task
provides the annotations, and the corpus is available for research purposes
under the Reuters Corpus agreements administered by NIST
(https://trec.nist.gov/data/reuters/reuters.html). The data was used for
evaluation only: nothing was trained on it, and it is not included in this
release or in the PromptVeil repository.
