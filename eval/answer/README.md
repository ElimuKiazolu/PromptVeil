# Answer quality (P13)

Does masking with realistic stand-ins keep the AI's answers as good as
sending the prompt unmasked, and better than placeholder tags or deleting
the values? (Paper target: LLM-judge score within 10% of unmasked, and above
both baselines.)

## Tasks

`tasks.jsonl`: 210 everyday requests with personal details (7 kinds × 3
templates × 10: email, letter, summary, schedule, record, rewrite, advice),
built by `extension/scripts/answer/tasks.ts` (seed 1302; SHA-256 pinned in
`extension/scripts/answer/config.ts`). All values are fictional: invented
names, organisations and streets, example.com addresses, UK 07400 mobile
numbers and fixture phone numbers outside fictional ranges, the two
published test card numbers the detector keeps detectable, generated IBANs,
NINOs, SSNs and CPFs with valid check digits. Each task carries its tags
form (`[PERSON_1]`, `[EMAIL_1]`, …) and its deletion form.

## Conditions

| Condition | Prompt sent to the model | Answer shown to the user |
|---|---|---|
| Unmasked | as written | as given |
| Unmasked, second sample | as written (second sample) | as given (chance variation between two answers) |
| PromptVeil | masked by the extension in the browser (local ChatGPT copy, real build) | restored by the extension, read from the page |
| Tags | each inserted value as a typed placeholder | placeholders replaced by the real values (best case for a placeholder tool) |
| Deletion | inserted values removed | as given |

The baselines mask exactly the inserted values (perfect detection);
PromptVeil masks what its own detector finds. One answer model for all
(`gemini-3.5-flash-lite`, default sampling, no system prompt), through the
Gemini API. Every answer and judgement is cached in `cache/` (committed), so
the scores can be recomputed without the API.

## Measures

- Judge: `gemma-4-31b-it`, an open model of another family than the
  answer model (so it does not grade its own family's writing), sees the
  request as the user wrote it and the five final answers in a seeded
  random order under neutral labels, and grades each from 1 to 10 (a JSON
  object, parsed strictly; a reply that is not one is asked again, up to
  three samples). It is never told which condition an answer came from.
  (`gemini-3.5-flash` was tried first; its free daily quota of about 20
  requests could not judge 210 tasks.)
- Similarity: cosine similarity of each final answer's embedding
  (`gemini-embedding-001`) to the first unmasked answer's.
- Details kept: of the inserted values the first unmasked answer contains,
  the share each final answer contains.
- Stand-ins left visible in PromptVeil's restored answers (also a street
  line or one name part), and placeholders the tags condition left.
- 95% bootstrap intervals over tasks (1,000 paired resamples, seed 1302).

## Running it (in `extension/`, with GEMINI_API_KEY set)

```
npm run eval:answer -- tasks              # writes tasks.jsonl (checks the hash)
npm run eval:answer -- answers            # unmasked ×2, tags, deletion
npm run eval:answer:standins              # PromptVeil, headless Chrome, local copy
npm run eval:answer -- judge
npm run eval:answer -- score              # eval/results/answer/
```

Each step continues from the cache after an interruption. Results:
`eval/results/answer/results.md`, `results.json`, `per-task.csv`.

## Limits

The judge sees all five answers together (comparative grading); it is
smaller than frontier judges. The PromptVeil condition
runs on the local copy of ChatGPT, not the live site. English only.
