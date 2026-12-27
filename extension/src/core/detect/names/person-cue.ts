/**
 * A person cue right next to a single word (owner, P8.6): one of call, ask,
 * tell, email, message, meet, thank, cc, remind, ping, text, invite,
 * introduce, congratulate directly before it ("Call Mark tomorrow", "cc:
 * Mark", "Remind Hope"), or a possessive 's directly after it ("Mark's
 * notes"). With such a cue a name part from another chat that is also an
 * ordinary or common word is used as a name; without one the plain-word
 * guard keeps it as written ("Mark the date", "Remind Hope about it").
 */

const CUES = new Set([
  'call',
  'ask',
  'tell',
  'email',
  'message',
  'meet',
  'thank',
  'cc',
  'remind',
  'ping',
  'text',
  'invite',
  'introduce',
  'congratulate',
]);

const GAP = /[ \t\u00a0]/u;
const LETTER = /\p{L}/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;
/** A possessive right after `end`, not running into another word. */
const AFTER = /^['’]s(?![\p{L}\p{N}])/u;

/** The word right before `start` (one gap of spaces, an optional ":"). */
function wordBefore(text: string, start: number): string | null {
  let at = start;
  while (at > 0 && GAP.test(text.charAt(at - 1))) at -= 1;
  if (at === start) return null;
  if (text.charAt(at - 1) === ':') at -= 1;
  const end = at;
  while (at > 0 && LETTER.test(text.charAt(at - 1))) at -= 1;
  if (at === end || (at > 0 && WORD_CHAR.test(text.charAt(at - 1)))) {
    return null;
  }
  return text.slice(at, end);
}

/** True when a person cue sits directly next to text[start, end). */
export function hasPersonCue(
  text: string,
  start: number,
  end: number,
): boolean {
  const before = wordBefore(text, start);
  if (before !== null && CUES.has(before.toLowerCase())) return true;
  return AFTER.test(text.slice(end, end + 3));
}
