/**
 * Per-script NER thresholds (P12.3).
 *
 * A model can be calibrated apart for the scripts it reads less well: whole
 * prompts in Chinese, Arabic, Hindi or Thai give it fewer clues than Latin
 * text, so an ordinary word there can score like a name. Each model in
 * src/shared/ner-model.ts may carry its own threshold and "possible" floor
 * for such a script, chosen on the validation split
 * (scripts/calibrate-ner.ts); every other span uses the model's base values.
 *
 * A span's script is the script most of its letters are written in. The
 * per-script values apply only while the threshold in use is the model's
 * calibrated one: a threshold the user set applies to every script alike.
 */
import type { NerModelInfo, NerScript } from '../../../shared/ner-model.ts';

export type { NerScript };

/** The masking threshold and "possible" floor for one span. */
export interface NerLimits {
  readonly threshold: number;
  readonly possibleFrom: number;
}

const SCRIPTS: readonly (readonly [NerScript, RegExp])[] = [
  ['Han', /\p{Script=Han}/u],
  ['Arabic', /\p{Script=Arabic}/u],
  ['Devanagari', /\p{Script=Devanagari}/u],
  ['Thai', /\p{Script=Thai}/u],
  ['Latin', /\p{Script=Latin}/u],
];

/**
 * The script most letters of `value` are written in; 'other' when they are
 * in none of the calibrated scripts (or there are none). Ties go to the
 * script listed first.
 */
export function scriptOf(value: string): NerScript | 'other' {
  const counts = new Map<NerScript | 'other', number>();
  for (const char of value) {
    const letter = /\p{L}/u.test(char);
    if (!letter && !/\p{M}/u.test(char)) continue;
    const found = SCRIPTS.find(([, pattern]) => pattern.test(char));
    // Combining marks shared by scripts (Arabic vowel signs are
    // "Inherited") follow their letter and are not counted.
    if (found === undefined && !letter) continue;
    const script = found === undefined ? 'other' : found[0];
    counts.set(script, (counts.get(script) ?? 0) + 1);
  }
  let best: NerScript | 'other' = 'other';
  let most = 0;
  for (const [script, count] of counts) {
    if (count > most) {
      best = script;
      most = count;
    }
  }
  return best;
}

/**
 * The limits for a span with text `value` under `threshold` (the one in
 * use): the model's own for the span's script when `threshold` is the
 * model's calibrated threshold, else `threshold` with the model's floor.
 */
export function limitsFor(
  model: NerModelInfo,
  value: string,
  threshold: number,
): NerLimits {
  const base = { threshold, possibleFrom: model.possibleFrom };
  if (threshold !== model.threshold || model.byScript === undefined)
    return base;
  const script = scriptOf(value);
  if (script === 'other') return base;
  return model.byScript[script] ?? base;
}
