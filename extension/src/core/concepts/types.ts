/**
 * The user's concepts (FB-1.4, AI concept masking): topics the user names
 * and describes, which PromptVeil finds in prompts by keywords and by
 * meaning (a sentence-embedding model on the device), not only by values.
 *
 * A concept belongs to a work profile (FB-1.3) or to every profile (null),
 * like the user's value rules. Its label, description, keywords, examples
 * and stand-in phrase can be confidential themselves ("the Falcon merger"),
 * so they are stored encrypted in the vault (src/core/vault/concepts.ts)
 * and never sent to a page: the in-page UI shows a matched sentence's
 * concept label only in the Review panel, next to the sentence itself.
 *
 * What a match does (`action`):
 * - mask: the sentence is replaced by the concept's stand-in phrase
 *   (restored in replies like any stand-in);
 * - warn: the sentence is listed in the Review panel ("possible"), masked
 *   unless the user sends it as written;
 * - block: the send is stopped; nothing goes out.
 */

export type ConceptAction = 'mask' | 'warn' | 'block';

export const CONCEPT_ACTIONS: readonly ConceptAction[] = [
  'mask',
  'warn',
  'block',
];

export function isConceptAction(value: unknown): value is ConceptAction {
  return (CONCEPT_ACTIONS as readonly unknown[]).includes(value);
}

export interface Concept {
  readonly id: string;
  /** A short name ("health", "the merger"). */
  readonly label: string;
  /** What the topic is about, in a sentence or two. */
  readonly description: string;
  /** Words or phrases that always mean the topic (variants included). */
  readonly keywords: readonly string[];
  /** Sentences about the topic, as the user would write them. */
  readonly examples: readonly string[];
  readonly action: ConceptAction;
  /** What a masked sentence becomes; restored in replies. */
  readonly standIn: string;
  /** The work profile (FB-1.3); null: every profile. */
  readonly profile: string | null;
  readonly createdAt: number;
}

/** What a new or changed concept says; the vault gives it its id and time. */
export type NewConcept = Omit<Concept, 'id' | 'createdAt'>;

export const MAX_CONCEPTS = 50;
export const MAX_LABEL = 60;
export const MAX_DESCRIPTION = 500;
export const MAX_KEYWORDS = 30;
export const MAX_KEYWORD = 60;
export const MAX_EXAMPLES = 10;
export const MAX_EXAMPLE = 300;
export const MAX_CONCEPT_STAND_IN = 120;

/** The stand-in phrase a new concept starts with. */
export function defaultConceptStandIn(label: string): string {
  const name = label.trim().replace(/\s+/gu, ' ');
  return `[a private ${name === '' ? 'topic' : name} matter]`;
}

export type ConceptProblem =
  | 'label-empty'
  | 'label-too-long'
  | 'description-too-long'
  | 'too-many-keywords'
  | 'keyword-too-long'
  | 'too-many-examples'
  | 'example-too-long'
  /** Neither keywords nor a description or examples: nothing to find it by. */
  | 'nothing-to-match'
  | 'stand-in-empty'
  | 'stand-in-too-long';

const clean = (value: string): string => value.trim().replace(/\s+/gu, ' ');

/** The concept as saved: spaces folded, empty entries and repeats dropped. */
export function tidyConcept(input: NewConcept): NewConcept {
  const unique = (values: readonly string[]): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const value of values.map(clean)) {
      const key = value.toLowerCase();
      if (value === '' || seen.has(key)) continue;
      seen.add(key);
      out.push(value);
    }
    return out;
  };
  return {
    ...input,
    label: clean(input.label),
    description: clean(input.description),
    keywords: unique(input.keywords),
    examples: unique(input.examples),
    standIn: clean(input.standIn),
  };
}

/** Why a (tidied) concept cannot be saved; empty when it can. */
export function conceptProblems(input: NewConcept): ConceptProblem[] {
  const problems: ConceptProblem[] = [];
  if (input.label === '') problems.push('label-empty');
  if (input.label.length > MAX_LABEL) problems.push('label-too-long');
  if (input.description.length > MAX_DESCRIPTION)
    problems.push('description-too-long');
  if (input.keywords.length > MAX_KEYWORDS) problems.push('too-many-keywords');
  if (input.keywords.some((keyword) => keyword.length > MAX_KEYWORD))
    problems.push('keyword-too-long');
  if (input.examples.length > MAX_EXAMPLES) problems.push('too-many-examples');
  if (input.examples.some((example) => example.length > MAX_EXAMPLE))
    problems.push('example-too-long');
  if (
    input.keywords.length === 0 &&
    input.description === '' &&
    input.examples.length === 0
  ) {
    problems.push('nothing-to-match');
  }
  if (input.standIn === '') problems.push('stand-in-empty');
  if (input.standIn.length > MAX_CONCEPT_STAND_IN)
    problems.push('stand-in-too-long');
  return problems;
}

/** The concepts in force for a work profile: its own and every profile's. */
export function conceptsFor(
  concepts: readonly Concept[],
  profile: string,
): Concept[] {
  return concepts.filter(
    (concept) => concept.profile === null || concept.profile === profile,
  );
}

/** Which action wins when a sentence matches several concepts. */
export function strongerAction(
  a: ConceptAction,
  b: ConceptAction,
): ConceptAction {
  const rank = (action: ConceptAction): number =>
    action === 'block' ? 2 : action === 'mask' ? 1 : 0;
  return rank(a) >= rank(b) ? a : b;
}

/** Thrown when a prompt is about a concept the user blocks: nothing is sent. */
export class ConceptBlockedError extends Error {
  /** How many sentences are about a blocked concept. */
  readonly count: number;

  constructor(count: number) {
    super('concept-blocked');
    this.name = 'ConceptBlockedError';
    this.count = count;
  }
}
