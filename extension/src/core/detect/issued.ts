/**
 * Stand-ins issued in a conversation are never detected again, also in
 * part: a detector may read only a piece of a stand-in as a value (the
 * first name of a lower-case stand-in name, a stand-in organisation's
 * family name), which an exact "is this a stand-in" check would miss.
 */
import type { Detection } from '../../shared/entities.ts';

const WORD = /[\p{L}\p{N}]/u;
/** Scripts written without spaces between words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

const isWordChar = (char: string): boolean =>
  char !== '' && WORD.test(char) && !UNSPACED.test(char);

const escape = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Where the stand-ins occur in `text` (any case, whole words). */
function occurrences(
  text: string,
  standIns: readonly string[],
): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const add = (start: number, end: number): void => {
    const glued =
      (isWordChar(text.charAt(start - 1)) &&
        !UNSPACED.test(text.charAt(start))) ||
      (isWordChar(text.charAt(end)) && !UNSPACED.test(text.charAt(end - 1)));
    if (!glued) out.push({ start, end });
  };
  const lower = text.toLowerCase();
  // Lower-casing keeps offsets for nearly every text; plain searches then
  // cost little however many stand-ins the conversation has.
  const sameOffsets = lower.length === text.length;
  for (const standIn of standIns) {
    if (standIn.length === 0) continue;
    const needle = standIn.toLowerCase();
    if (sameOffsets && needle.length === standIn.length) {
      for (
        let at = lower.indexOf(needle);
        at !== -1;
        at = lower.indexOf(needle, at + 1)
      ) {
        add(at, at + needle.length);
      }
      continue;
    }
    // Case-insensitive search on the text itself, so offsets stay exact.
    for (const match of text.matchAll(new RegExp(escape(standIn), 'giu'))) {
      add(match.index, match.index + match[0].length);
    }
  }
  return out;
}

/** The detections that do not lie inside an issued stand-in. */
export function withoutIssued(
  text: string,
  detections: readonly Detection[],
  standIns: readonly string[],
): Detection[] {
  if (standIns.length === 0 || detections.length === 0) return [...detections];
  const spans = occurrences(text, standIns);
  if (spans.length === 0) return [...detections];
  return detections.filter(
    (found) =>
      !spans.some((span) => span.start <= found.start && found.end <= span.end),
  );
}
