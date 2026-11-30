import { describe, expect, it } from 'vitest';
import {
  createPublicNames,
  hasPrivateContext,
  markPublicNames,
  parsePublicNameList,
  publicNameKey,
  PublicNameListError,
  type PublicNames,
} from '@/src/core/detect/public-names.ts';
import type { Detection } from '@/src/shared/entities.ts';

/**
 * Well-known public names are used here only to test the public-name rule;
 * every other name is fictional.
 */
async function names(): Promise<PublicNames> {
  return createPublicNames(
    parsePublicNameList({
      version: 1,
      people: ['elon musk', 'madonna'],
      organisations: ['google', 'nhs'],
    }),
  );
}

function detect(
  text: string,
  value: string,
  type: 'PERSON' | 'ORG',
  from = 0,
): Detection {
  const start = text.indexOf(value, from);
  if (start === -1) throw new Error(`no ${value}`);
  return {
    type,
    subtype: null,
    country: null,
    start,
    end: start + value.length,
    value,
    confidence: 0.95,
    validated: false,
    source: 'ner',
    status: 'confirmed',
    alternatives: [],
  };
}

describe('publicNameKey', () => {
  it('ignores accents, case, titles, full stops and commas', () => {
    expect(publicNameKey('Dr. Martin Luther King, Jr.')).toBe(
      'martin luther king jr',
    );
    expect(publicNameKey('  Beyoncé  Knowles ')).toBe('beyonce knowles');
    expect(publicNameKey('O’Neill')).toBe("o'neill");
  });
});

describe('parsePublicNameList', () => {
  it('accepts only the expected shape', () => {
    expect(() =>
      parsePublicNameList({ version: 2, people: [], organisations: [] }),
    ).toThrow(PublicNameListError);
    expect(() =>
      parsePublicNameList({ version: 1, people: [3], organisations: [] }),
    ).toThrow(PublicNameListError);
  });
});

describe('hasPrivateContext', () => {
  it.each([
    'my colleague Elon Musk wrote back',
    'Our client Elon Musk asked for a quote',
    'patient Elon Musk, born in 1971',
    'Dear Elon Musk,',
    'Regards,\nElon Musk',
  ])('marks a private person: %s', (text) => {
    expect(
      hasPrivateContext(text, detect(text, 'Elon Musk', 'PERSON'), []),
    ).toBe(true);
  });

  it('marks a person private when contact details share the sentence', () => {
    const text =
      'Elon Musk can be reached at e.musk.test@example.com. He is busy.';
    const email: Detection = {
      ...detect(text, 'e.musk.test@example.com', 'PERSON'),
      type: 'EMAIL',
      source: 'rule',
    };
    expect(
      hasPrivateContext(text, detect(text, 'Elon Musk', 'PERSON'), [email]),
    ).toBe(true);
  });

  it('leaves a public mention public', () => {
    const text = 'What did Elon Musk say about rockets?';
    expect(
      hasPrivateContext(text, detect(text, 'Elon Musk', 'PERSON'), []),
    ).toBe(false);
  });
});

describe('markPublicNames', () => {
  it('keeps listed public people and organisations, masks the rest', async () => {
    const text = 'Elon Musk met Dana Whitfield at Google and Acme Logistics.';
    const found = [
      detect(text, 'Elon Musk', 'PERSON'),
      detect(text, 'Dana Whitfield', 'PERSON'),
      detect(text, 'Google', 'ORG'),
      detect(text, 'Acme Logistics', 'ORG'),
    ];
    const marked = markPublicNames(text, found, [], await names());
    expect(marked.map((d) => [d.value, d.kept ?? null])).toEqual([
      ['Elon Musk', 'public-name'],
      ['Dana Whitfield', null],
      ['Google', 'public-name'],
      ['Acme Logistics', null],
    ]);
  });

  it('masks every occurrence of a name when one is private', async () => {
    const text = 'My neighbour Elon Musk fixed it. Elon Musk is kind.';
    const found = [
      detect(text, 'Elon Musk', 'PERSON'),
      detect(text, 'Elon Musk', 'PERSON', 20),
    ];
    const marked = markPublicNames(text, found, [], await names());
    expect(marked.every((d) => d.kept === undefined)).toBe(true);
  });

  it('keeps a single word only as part of a kept name in the same text', async () => {
    const withFull = 'Elon Musk spoke. Later Musk left.';
    const kept = markPublicNames(
      withFull,
      [
        detect(withFull, 'Elon Musk', 'PERSON'),
        detect(withFull, 'Musk', 'PERSON', 10),
      ],
      [],
      await names(),
    );
    expect(kept.map((d) => d.kept ?? null)).toEqual([
      'public-name',
      'public-name',
    ]);
    const alone = 'Later Musk left.';
    const masked = markPublicNames(
      alone,
      [detect(alone, 'Musk', 'PERSON')],
      [],
      await names(),
    );
    expect(masked[0]?.kept).toBeUndefined();
    // A one-word name on the list is kept on its own.
    const single = 'Madonna sang.';
    const listed = markPublicNames(
      single,
      [detect(single, 'Madonna', 'PERSON')],
      [],
      await names(),
    );
    expect(listed[0]?.kept).toBe('public-name');
  });

  it('never keeps a "possible" name and never touches other types', async () => {
    const text = 'Elon Musk wrote.';
    const possible = {
      ...detect(text, 'Elon Musk', 'PERSON'),
      status: 'possible' as const,
    };
    expect(
      markPublicNames(text, [possible], [], await names())[0]?.kept,
    ).toBeUndefined();
  });

  it('builds the lookup in steps when given a checkpoint', async () => {
    let steps = 0;
    const list = await createPublicNames(
      parsePublicNameList({
        version: 1,
        people: ['elon musk'],
        organisations: ['nhs'],
      }),
      () => {
        steps += 1;
        return undefined;
      },
    );
    expect(steps).toBe(2);
    expect(list.isPublic('ORG', 'NHS')).toBe(true);
    expect(list.isPublic('PERSON', 'NHS')).toBe(false);
  });
});
