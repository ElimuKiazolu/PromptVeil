/**
 * Organisations in short saved texts (owner, P8.3 fix): chat titles,
 * renames and card names are a few Title-Case words, which the model reads
 * as an organisation far more often than in sentences ("Rota notes" was
 * blocked live as an ORG). In such a text an organisation found only by the
 * model counts only with evidence:
 * - its own words: a legal form or a word naming a kind of organisation
 *   (surrogate/org.ts);
 * - a high score and at least one word that is not a common word;
 * - otherwise it is kept (`kept: 'short-text'`), and the caller's rule masks
 *   it only when the same value was masked earlier in the conversation
 *   (pipeline.ts `needsMasking` with `maskedBefore`), the third kind of
 *   evidence.
 * PERSON, rule types, carried values and name-list findings are unchanged.
 * Applied by the write check only (titles, renames, settings, cards), never
 * to a Send or a message request's check.
 */
import type { Detection } from '../../../shared/entities.ts';

/** At most this many characters (trimmed), on one line, is a short text. */
export const SHORT_TEXT_MAX_CHARS = 80;
/** At most this many words is a short text. */
export const SHORT_TEXT_MAX_WORDS = 10;
/**
 * A model score from which an organisation in a short text counts when one
 * of its words is not an ordinary word. Chosen by `npm run measure:titles`
 * (owner's rule: plain-title blocks at most 2 %, bare organisation names
 * blocked as often as possible): with SCOWL up to size 55 and surnames of
 * the writer's locales, 0.50 kept plain titles at 1.1 % and blocked every
 * bare organisation name (ml/calibration/titles-results.md).
 */
export const SHORT_ORG_HIGH_SCORE = 0.5;

/** True for a short saved text: one line, few characters and words. */
export function isShortText(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= SHORT_TEXT_MAX_CHARS &&
    !/[\r\n]/u.test(trimmed) &&
    trimmed.split(/\s+/u).length <= SHORT_TEXT_MAX_WORDS
  );
}

export interface ShortOrgEvidence {
  /** A legal form or an organisation kind word in the value. */
  readonly hasOrgWords: (value: string) => boolean;
  /** True for a common word (lower case); never true if lists are missing. */
  readonly isCommonWord: (word: string) => boolean;
  /** The high score (default SHORT_ORG_HIGH_SCORE; measurements vary it). */
  readonly highScore?: number;
}

const WORD = /\p{L}[\p{L}\p{M}'’-]*/gu;

/**
 * The ordinary-word test of the rule: in the lists (SCOWL's ordinary words,
 * Faker's word lists) and not a family name of the writer's locales in the
 * stand-in lists, since a surname such as Smith or Hall is also an
 * ordinary word and organisations are named after people.
 */
export function ordinaryWordTest(
  ordinary: ReadonlySet<string>,
  isFamilyName: (word: string) => boolean,
): (word: string) => boolean {
  return (word) => ordinary.has(word) && !isFamilyName(word);
}

/** True when some word of `value` (two letters or more) is not common. */
function hasUncommonWord(
  value: string,
  isCommonWord: (word: string) => boolean,
): boolean {
  return [...value.matchAll(WORD)].some(
    (match) =>
      Array.from(match[0]).length >= 2 && !isCommonWord(match[0].toLowerCase()),
  );
}

/** True for an organisation this rule may keep: the model's, confirmed. */
export const needsOrgEvidence = (detection: Detection): boolean =>
  detection.type === 'ORG' &&
  detection.source === 'ner' &&
  detection.status === 'confirmed' &&
  detection.kept === undefined;

/**
 * The detections of a short text with each model-only organisation that
 * has no evidence marked kept (see the module comment). Texts that are not
 * short come back unchanged.
 */
export function keepUnevidencedOrgs(
  text: string,
  detections: readonly Detection[],
  evidence: ShortOrgEvidence,
): Detection[] {
  if (!isShortText(text)) return [...detections];
  return detections.map((detection) => {
    if (!needsOrgEvidence(detection)) return detection;
    const evident =
      evidence.hasOrgWords(detection.value) ||
      (detection.confidence >= (evidence.highScore ?? SHORT_ORG_HIGH_SCORE) &&
        hasUncommonWord(detection.value, evidence.isCommonWord));
    return evident ? detection : { ...detection, kept: 'short-text' };
  });
}
