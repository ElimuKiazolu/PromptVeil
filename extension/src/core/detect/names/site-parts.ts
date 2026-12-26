/**
 * Single name parts typed alone in another chat ("What do you remember
 * about Priya?", P8.4, owner-approved guards): candidate words for the
 * vault's per-site name parts (core/vault/site.ts). A word is a candidate
 * only when it is capitalised ("Priya", not "priya" or "PRIYA"), has three
 * letters or more, is a given or family name in the stand-in name index,
 * is not an ordinary or common word ("Will", "Rose", "Hope" are not) unless
 * it is a part of a person masked in the chat shown now ("Mark" after "Mark
 * Ellison" there, owner P8.6) or a person cue sits right next to it ("Call
 * Mark", "Mark's"; person-cue.ts), and is outside every detection already
 * made. The caller masks a candidate
 * only when the vault knows it as exactly one person's part on the site;
 * every other candidate stays as written and is counted.
 */
import type { Detection } from '../../../shared/entities.ts';
import { hasPersonCue } from './person-cue.ts';

export interface NameWordCandidate {
  readonly start: number;
  readonly end: number;
  readonly value: string;
}

export interface NameWordTests {
  /** True for a given or family name of the name index (lower case). */
  readonly isName: (word: string) => boolean;
  /** True for an ordinary or common word (lower case). */
  readonly isOrdinary: (word: string) => boolean;
  /**
   * True for a name part (lower case) of a person masked in the chat shown
   * now: such a part is a candidate even when it is an ordinary word.
   */
  readonly isHeldHere?: (word: string) => boolean;
}

const CAPITALISED = /(?<![\p{L}\p{N}'’-])\p{Lu}\p{Ll}{2,}(?![\p{L}\p{N}])/gu;

export function nameWordCandidates(
  text: string,
  taken: readonly Pick<Detection, 'start' | 'end'>[],
  tests: NameWordTests,
): NameWordCandidate[] {
  const out: NameWordCandidate[] = [];
  for (const match of text.matchAll(CAPITALISED)) {
    const start = match.index;
    const end = start + match[0].length;
    if (taken.some((found) => found.start < end && start < found.end)) {
      continue;
    }
    const lower = match[0].toLowerCase();
    if (!tests.isName(lower)) continue;
    if (
      tests.isOrdinary(lower) &&
      tests.isHeldHere?.(lower) !== true &&
      !hasPersonCue(text, start, end)
    ) {
      continue;
    }
    out.push({ start, end, value: match[0] });
  }
  return out;
}

/**
 * The name parts (lower case) of the persons masked in a chat: the words of
 * each PERSON value of two words or more ("Mark Ellison" → mark, ellison).
 */
export function heldNameParts(
  values: readonly { readonly type: string; readonly real: string }[],
): string[] {
  const out = new Set<string>();
  for (const value of values) {
    if (value.type !== 'PERSON') continue;
    const words = value.real
      .trim()
      .split(/[\s-]+/u)
      .filter(Boolean);
    if (words.length < 2) continue;
    for (const word of words) out.add(word.toLowerCase());
  }
  return [...out];
}
