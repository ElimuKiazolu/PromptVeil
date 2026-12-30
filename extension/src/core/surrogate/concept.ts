/**
 * Stand-ins for sentences about the user's concepts (FB-1.4): the concept's
 * stand-in phrase ("[a private health matter]"), numbered from the second
 * attempt on ("[a private health matter 2]"), so two sentences about one
 * concept in a conversation restore to their own sentences. The phrase
 * comes from the environment (the detection module, which found the
 * sentence); a sentence without one has no stand-in, and the send is
 * blocked.
 */
import { conceptStandIn } from '../concepts/match.ts';
import type { Generator } from './types.ts';

export const conceptSentenceStandIn: Generator = ({
  request,
  attempt,
  env,
}) => {
  const phrase = env.conceptPhrase?.(request.normalised);
  if (phrase === undefined) return null;
  return { value: conceptStandIn(phrase, attempt), reserved: false };
};

/** A stand-in phrase: any text other than the sentence itself. */
export function isWellFormedConceptStandIn(
  standIn: string,
  value: string,
): boolean {
  const text = standIn.trim();
  return text !== '' && text !== value.trim();
}
