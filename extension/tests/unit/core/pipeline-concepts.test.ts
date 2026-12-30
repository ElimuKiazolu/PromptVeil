import { describe, expect, it } from 'vitest';
import { normaliseReal } from '@/src/core/detect/normal-form.ts';
import {
  createPipeline,
  MASKABLE_TYPES,
  type CommittedValue,
  type IssueVault,
} from '@/src/core/pipeline.ts';
import type { ReviewAnswer, ReviewRequest } from '@/src/core/review/types.ts';
import type { Detection, EntityType } from '@/src/shared/entities.ts';
import { testEngine, testEnv } from '../word-lists.ts';

/** Fictional values. */
const PROMPT =
  'Book a room for Friday. I start chemo next week, write to robin_hale@example.com about it. Thanks.';
const SENTENCE =
  'I start chemo next week, write to robin_hale@example.com about it.';
const PHRASE = '[a private health matter]';

function at(
  type: EntityType,
  value: string,
  options: Partial<Detection> = {},
): Detection {
  const start = PROMPT.indexOf(value);
  if (start === -1) throw new Error(`no ${value}`);
  return {
    type,
    subtype: null,
    country: null,
    start,
    end: start + value.length,
    value,
    confidence: 0.9,
    validated: true,
    source: 'rule',
    status: 'confirmed',
    alternatives: [],
    ...options,
  };
}

const EMAIL = at('EMAIL', 'robin_hale@example.com');
const CONCEPT = at('CONCEPT', SENTENCE, {
  source: 'concept',
  concept: 'c-health',
  validated: false,
});

function vault(stored: string[]): IssueVault {
  let number = 0;
  return {
    prepare: (items) =>
      Promise.resolve({
        dateOffsetDays: 0,
        values: items.map(() => {
          number += 1;
          return {
            kind: 'new' as const,
            seed: new Uint8Array(32).fill(number),
            number,
          };
        }),
      }),
    commit: (entries) => {
      stored.push(...entries.map((entry) => entry.item.value));
      return Promise.resolve({
        values: entries.map((entry): CommittedValue => ({
          kind: 'inserted',
          standIn: entry.standIn,
        })),
        missing: 0,
      });
    },
  };
}

function setUp(
  detections: readonly Detection[],
  answer?: (request: ReviewRequest) => ReviewAnswer,
) {
  const stored: string[] = [];
  const requests: ReviewRequest[] = [];
  const phrase = normaliseReal('CONCEPT', null, null, SENTENCE);
  const env = {
    ...testEnv(),
    conceptPhrase: (normalised: string) =>
      normalised === phrase ? PHRASE : undefined,
  };
  const pipeline = createPipeline({
    detect: () => Promise.resolve([...detections]),
    normalise: (d) => normaliseReal(d.type, d.subtype, d.country, d.value),
    engine: () => Promise.resolve(testEngine(env)),
    mask: (_items, issue) => issue(vault(stored)),
    preview: (_items, issue) => issue(vault([])),
    isIssued: () => false,
    entityTypes: () => MASKABLE_TYPES,
    ...(answer === undefined
      ? {}
      : {
          review: (request: ReviewRequest) => {
            requests.push(request);
            return Promise.resolve(answer(request));
          },
        }),
  });
  return { pipeline, stored, requests };
}

describe('sentences about a concept (FB-1.4)', () => {
  it('replaces a masked sentence whole, values inside it included', async () => {
    const { pipeline, stored } = setUp([EMAIL, CONCEPT]);
    const sent = await pipeline.transform(PROMPT);
    expect(sent).toBe(`Book a room for Friday. ${PHRASE} Thanks.`);
    // The email inside goes out with the sentence's stand-in: no mapping.
    expect(stored).toEqual([SENTENCE]);
  });

  it('numbers the phrase when the first is taken in the chat', async () => {
    const stored: string[] = [];
    const phrase = normaliseReal('CONCEPT', null, null, SENTENCE);
    const pipeline = createPipeline({
      detect: () => Promise.resolve([CONCEPT]),
      normalise: (d) => normaliseReal(d.type, d.subtype, d.country, d.value),
      engine: () =>
        Promise.resolve(
          testEngine({
            ...testEnv(),
            conceptPhrase: (n) => (n === phrase ? PHRASE : undefined),
          }),
        ),
      mask: (_items, issue) => issue(vault(stored)),
      // Another sentence of the chat has the phrase already.
      isIssued: (value) => value === PHRASE,
      entityTypes: () => MASKABLE_TYPES,
    });
    expect(await pipeline.transform(PROMPT)).toBe(
      'Book a room for Friday. [a private health matter 2] Thanks.',
    );
  });

  it('lists a warn sentence in Review; sent as written, the email inside is still masked', async () => {
    const { pipeline, stored, requests } = setUp(
      [EMAIL, { ...CONCEPT, status: 'possible' }],
      (request) => ({
        choices: new Map(
          request.items.map((item) => [
            item.key,
            {
              action:
                item.item.type === 'CONCEPT'
                  ? ('release' as const)
                  : ('mask' as const),
            },
          ]),
        ),
      }),
    );
    const sent = await pipeline.transform(PROMPT);
    const concept = requests[0]?.items.find((i) => i.item.type === 'CONCEPT');
    expect(concept).toMatchObject({ status: 'possible', concept: 'c-health' });
    expect(sent).toContain('I start chemo next week');
    expect(sent).not.toContain('robin_hale@example.com');
    expect(stored).toEqual(['robin_hale@example.com']);
  });

  it('masks a warn sentence the user keeps masked in Review', async () => {
    const { pipeline } = setUp(
      [EMAIL, { ...CONCEPT, status: 'possible' }],
      () => ({ choices: new Map() }),
    );
    expect(await pipeline.transform(PROMPT)).toBe(
      `Book a room for Friday. ${PHRASE} Thanks.`,
    );
  });

  it('blocks a send whose sentence has no phrase (fail closed)', async () => {
    const stored: string[] = [];
    const pipeline = createPipeline({
      detect: () => Promise.resolve([CONCEPT]),
      normalise: (d) => normaliseReal(d.type, d.subtype, d.country, d.value),
      engine: () => Promise.resolve(testEngine()),
      mask: (_items, issue) => issue(vault(stored)),
      isIssued: () => false,
      entityTypes: () => MASKABLE_TYPES,
    });
    await expect(pipeline.transform(PROMPT)).rejects.toThrow();
    expect(stored).toEqual([]);
  });
});
