# PromptVeil sentence-embedding model (embed-minilm-1)

On-device sentence embeddings for PromptVeil's private topics (concept
masking): the user describes a topic (a label, a short description,
optional keywords and example sentences), and PromptVeil finds the
sentences of a prompt that are about it, by keywords and by meaning, and
masks them with the topic's stand-in, asks in its Review panel, or stops
the message. The model runs in the extension (ONNX Runtime Web, WASM) and
is loaded only when the user has defined a topic.

## What it is

- Base model: [sentence-transformers/all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2),
  revision `1110a243fdf4706b3f48f1d95db1a4f5529b4d41` (Apache-2.0): a
  6-layer MiniLM (22.7M parameters, uncased English WordPiece vocabulary of
  30,522) trained by the sentence-transformers project on over a billion
  English sentence pairs for semantic similarity. Its weights are not
  trained further here.
- Conversion (`ml/embed/convert.py`): ONNX export with Optimum (feature
  extraction, opset 14, checked against PyTorch), then the same dynamic
  8-bit quantisation as PromptVeil's NER model (MatMul weights int8 per
  output channel, embedding tables uint8).
- Embedding: the mean of the last hidden states over the text's tokens,
  scaled to length 1 (the model's own pooling); at most 256 tokens per text
  (the model's training length). 384 values.
- English-first: the model was trained on English; other languages are not
  measured, and keywords are the dependable way to name a topic in them.

## Parity with the fp32 export

On 12 sentences (`ml/embed/convert.py`): cosine of each int8 embedding with
its fp32 one at least 0.987 (mean 0.993); the largest change of any pair's
similarity 0.025; the order of all 66 pair similarities is kept (rank
correlation 0.989). The extension's pooling (`src/offscreen/embed-model.ts`,
Transformers.js) gives the same values as ONNX Runtime in Python to five
decimals.

## Accuracy for private topics

PromptVeil's labelled concept set (`eval/concepts`, generated with
fictional fillers): six topics as a user would define them (health, a
legal case, money trouble, a confidential acquisition, a secret job search,
family problems), sentences about them, ordinary prompts, and the same
subjects asked in general ("what are the side effects of antidepressants?"),
which are labelled as not about the user's topic. Validation and evaluation
come from disjoint templates. Every sentence is matched against all six
topics. Threshold: the highest validation F1 with precision at least 80 %:
cosine **0.25** (`ml/calibration/concepts-results.md`).

Evaluation split (55 sentences about a topic, 35 ordinary prompts, 12
general questions):

| Matching | Precision | Recall | F1 | False alarms on ordinary prompts | on general questions |
| --- | ---: | ---: | ---: | ---: | ---: |
| Keywords and meaning (as shipped) | 76.6 | 89.1 | 82.3 | 1 of 35 | 10 of 12 |
| Meaning only | 75.8 | 85.5 | 80.3 | 1 of 35 | 9 of 12 |
| Keywords only | 81.3 | 23.6 | 36.6 | 0 of 35 | 3 of 12 |

Limits: the set is small (55 topic sentences per split), templated and
English; most false alarms are general questions on a topic's subject,
which the model cannot tell from the user's own matter, so a user who
protects "my health" will also see a general health question masked or
listed for review. A sentence of fewer than three words is matched by
keywords only.

## Size

- `model_quantized.onnx`: 22,996,637 bytes (23.00 MB; fp32 export 90.4 MB).

## Files

| File | Use |
| --- | --- |
| `model_quantized.onnx` | The int8 model (Transformers.js "q8" name) |
| `config.json` | Model configuration |
| `tokenizer.json`, `tokenizer_config.json`, `special_tokens_map.json` | WordPiece tokenizer |
| `LICENSE` | Apache License 2.0 |
| `NOTICE` | Attribution and the changes made |
| `MODEL_CARD.md` | This file |
