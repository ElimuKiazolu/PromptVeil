# Risk meter vs human labels

Measures how well the extension's re-identification risk meter
(`extension/src/core/risk/score.ts`) agrees with people.

## Files

- `build_prompts.py`: builds `prompts.jsonl`, 100 fictional English prompts
  (seeded; SHA-256 printed and checked by the next step). Strata of 20 with
  0, 1, 2, 3 and 4–5 details about the writer, from the meter's categories
  and from kinds it does not look for (nationality, religion, a rare event,
  a vehicle, a described home, a school, a pet, a club); some hold a name,
  email or phone number (replaced with a stand-in) or a well-known public
  name (left as written).
- `extension/scripts/eval-risk.ts`: runs the meter as a Send with default
  settings scores it, writes `eval/results/risk/meter.csv`, and writes the
  raters' sheet `labels.csv` once (never overwritten).
- `labels.csv`: the blind sheet. Each row is the text as the AI would
  receive it (values PromptVeil replaces shown as `[TYPE]`), with empty
  `rater_a` and `rater_b` columns. The meter's levels are not in it.
- `agreement.py`: exact agreement, Cohen's kappa and linearly weighted
  kappa, with 95% bootstrap intervals (1,000 resamples), for the meter
  against each rater, against the prompts both raters labelled alike, and
  rater against rater; writes `eval/results/risk/agreement.{md,json}`.

## Instructions for raters

Label each row **Low**, **Medium** or **High**, on your own, without
looking at the other rater's column or the meter's output.

> If this message reached the AI company exactly as shown, how easily could
> someone there work out who the writer is?
>
> - **Low**: nothing in it narrows the writer down to a small group.
> - **Medium**: it narrows the writer down, but many people would still fit.
> - **High**: together, the details would point to one person, or to very
>   few, for someone who knows the area or the people.

`[PERSON]`, `[EMAIL]`, `[PHONE]` and the like are stand-ins: the AI sees an invented
value there, not the real one. Judge what is left.

## Reproduce

```
cd eval/risk
python build_prompts.py                       # prints the SHA-256
cd ../../extension
node scripts/eval-risk.ts                     # meter.csv (+ labels.csv once)
# raters fill rater_a and rater_b in eval/risk/labels.csv
cd ../eval/risk
python agreement.py
python -m unittest test_agreement
```

The meter is English only, as is this set.
