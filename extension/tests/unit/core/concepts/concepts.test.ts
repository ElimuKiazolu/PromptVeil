import { describe, expect, it, vi } from 'vitest';
import { chunks, createEmbedCache } from '@/src/core/concepts/cache.ts';
import {
  createKeywordMatcher,
  keywordPattern,
  wordForms,
} from '@/src/core/concepts/keywords.ts';
import {
  conceptDetections,
  conceptStandIn,
  cosine,
  indexConcept,
  isMeaningUnit,
  matchUnits,
  meaningScore,
} from '@/src/core/concepts/match.ts';
import { EmbeddingError, meanPooled } from '@/src/core/concepts/pool.ts';
import {
  conceptProblems,
  conceptsFor,
  defaultConceptStandIn,
  strongerAction,
  tidyConcept,
  type Concept,
  type NewConcept,
} from '@/src/core/concepts/types.ts';
import { nerUnits } from '@/src/core/detect/ner/units.ts';

/** Fictional concepts. */
const HEALTH: Concept = {
  id: 'c-health',
  label: 'health',
  description: 'My own health and treatment.',
  keywords: ['biopsy', 'chemotherapy'],
  examples: [],
  action: 'mask',
  standIn: '[a private health matter]',
  profile: null,
  createdAt: 1,
};
const MERGER: Concept = {
  ...HEALTH,
  id: 'c-merger',
  label: 'the merger',
  keywords: ['Falcon deal'],
  action: 'block',
  standIn: '[a private merger matter]',
  profile: 'work',
};

/** A unit vector along one axis (embeddings are L2-normalised). */
function axis(i: number, size = 4): Float32Array {
  const v = new Float32Array(size);
  v[i] = 1;
  return v;
}

describe('concept definitions', () => {
  it('tidies spaces, empty entries and repeats', () => {
    const tidied = tidyConcept({
      label: '  my   health ',
      description: ' What  my doctor says. ',
      keywords: ['Biopsy', ' biopsy', '', 'chemo  therapy'],
      examples: ['', 'I see my GP on Monday.'],
      action: 'warn',
      standIn: ' [a private health matter] ',
      profile: null,
    });
    expect(tidied).toEqual({
      label: 'my health',
      description: 'What my doctor says.',
      keywords: ['Biopsy', 'chemo therapy'],
      examples: ['I see my GP on Monday.'],
      action: 'warn',
      standIn: '[a private health matter]',
      profile: null,
    });
  });

  it('needs a label, a stand-in and something to match by', () => {
    const empty: NewConcept = {
      label: '',
      description: '',
      keywords: [],
      examples: [],
      action: 'mask',
      standIn: '',
      profile: null,
    };
    expect(conceptProblems(empty)).toEqual([
      'label-empty',
      'nothing-to-match',
      'stand-in-empty',
    ]);
    expect(conceptProblems(tidyConcept({ ...HEALTH }))).toEqual([]);
  });

  it('offers a default stand-in from the label', () => {
    expect(defaultConceptStandIn(' legal  case ')).toBe(
      '[a private legal case matter]',
    );
    expect(defaultConceptStandIn('')).toBe('[a private topic matter]');
  });

  it("applies a profile's own concepts and every profile's", () => {
    expect(conceptsFor([HEALTH, MERGER], 'personal')).toEqual([HEALTH]);
    expect(conceptsFor([HEALTH, MERGER], 'work')).toEqual([HEALTH, MERGER]);
  });

  it('lets block win over mask over warn', () => {
    expect(strongerAction('warn', 'mask')).toBe('mask');
    expect(strongerAction('block', 'mask')).toBe('block');
    expect(strongerAction('warn', 'warn')).toBe('warn');
  });
});

describe('keywords', () => {
  it('finds the usual English endings of the last word', () => {
    expect(wordForms('diagnosis')).toEqual(
      expect.arrayContaining(['diagnosis', 'diagnoses']),
    );
    expect(wordForms('therapy')).toEqual(
      expect.arrayContaining(['therapy', 'therapies']),
    );
    expect(wordForms('relapse')).toEqual(
      expect.arrayContaining(['relapsed', 'relapsing', 'relapses']),
    );
    // A keyword written with an ending stands for its plain form too.
    expect(wordForms('lawsuits')).toEqual(expect.arrayContaining(['lawsuit']));
  });

  it('matches whole words, any case, phrases across spaces or hyphens', () => {
    const matcher = createKeywordMatcher(['biopsy', 'Falcon deal']);
    expect(matcher.find('My Biopsies came back fine.')).toBe('biopsy');
    expect(matcher.find('The falcon-deals team met.')).toBe('Falcon deal');
    expect(matcher.find('The   Falcon   deal is close.')).toBe('Falcon deal');
    expect(matcher.find('Autobiopsy is not a word.')).toBeNull();
    expect(matcher.find('We watched a falcon.')).toBeNull();
  });

  it('ignores empty keywords', () => {
    expect(keywordPattern('   ')).toBeNull();
    expect(createKeywordMatcher(['']).find('anything')).toBeNull();
  });
});

describe('matching sentences', () => {
  const units = nerUnits(
    'I had a biopsy on Monday. Please book the venue for Friday. Hi.',
  );

  it('matches by keyword, and by meaning from the threshold', () => {
    const health = indexConcept({ ...HEALTH, keywords: [] }, [axis(0)]);
    const near = new Float32Array([0.6, 0.8, 0, 0]);
    const hits = matchUnits(units, [axis(0), near, null], [health], 0.7);
    expect(hits.map((hit) => [hit.text, hit.by])).toEqual([
      ['I had a biopsy on Monday.', 'meaning'],
    ]);
    const keyworded = indexConcept(HEALTH, []);
    expect(
      matchUnits(units, [null, null, null], [keyworded], 0.7).map((hit) => [
        hit.text,
        hit.by,
        hit.score,
      ]),
    ).toEqual([['I had a biopsy on Monday.', 'keyword', 1]]);
  });

  it('takes the strongest action when several concepts match', () => {
    const health = indexConcept(HEALTH, [axis(0)]);
    const merger = indexConcept({ ...MERGER, keywords: [] }, [axis(0)]);
    const [hit] = matchUnits(
      units,
      [axis(0), null, null],
      [health, merger],
      0.5,
    );
    expect(hit?.concept.id).toBe('c-merger');
    expect(hit?.action).toBe('block');
  });

  it('embeds only sentences of three words or more', () => {
    expect(isMeaningUnit('Hi.')).toBe(false);
    expect(isMeaningUnit('Thanks so much!')).toBe(true);
    expect(isMeaningUnit('x '.repeat(1500))).toBe(false);
  });

  it('turns mask and warn hits into detections; block hits are not', () => {
    const base = {
      start: 0,
      end: 5,
      text: 'About',
      by: 'keyword' as const,
      score: 1,
    };
    const detections = conceptDetections([
      { ...base, concept: HEALTH, action: 'mask' },
      { ...base, concept: { ...HEALTH, id: 'w' }, action: 'warn' },
      { ...base, concept: MERGER, action: 'block' },
    ]);
    expect(
      detections.map((d) => [d.type, d.status, d.concept, d.source]),
    ).toEqual([
      ['CONCEPT', 'confirmed', 'c-health', 'concept'],
      ['CONCEPT', 'possible', 'w', 'concept'],
    ]);
  });

  it('numbers the stand-in phrase from the second attempt', () => {
    expect(conceptStandIn('[a private health matter]', 0)).toBe(
      '[a private health matter]',
    );
    expect(conceptStandIn('[a private health matter]', 2)).toBe(
      '[a private health matter 3]',
    );
    expect(conceptStandIn('private', 1)).toBe('private 2');
  });

  it('scores by cosine with the closest anchor', () => {
    expect(cosine(axis(0), axis(0))).toBeCloseTo(1);
    expect(meaningScore(axis(1), [axis(0), axis(1)])).toBeCloseTo(1);
    expect(meaningScore(axis(1), [])).toBe(-1);
    expect(() => cosine(axis(0, 2), axis(0, 3))).toThrow(RangeError);
  });
});

describe('mean pooling', () => {
  it('averages token rows and scales to length 1', () => {
    const pooled = meanPooled(new Float32Array([3, 0, 1, 4]), 2, 2);
    // Mean (2, 2), normalised.
    expect(Array.from(pooled)).toEqual([
      expect.closeTo(Math.SQRT1_2, 6),
      expect.closeTo(Math.SQRT1_2, 6),
    ]);
  });

  it('refuses a wrong shape or a zero vector', () => {
    expect(() => meanPooled(new Float32Array(3), 2, 2)).toThrow(EmbeddingError);
    expect(() => meanPooled(new Float32Array(4), 2, 2)).toThrow(EmbeddingError);
  });
});

describe('the embedding cache', () => {
  it('embeds each text once, and again only after a failure', async () => {
    const batch = vi.fn((texts: readonly string[]) =>
      Promise.resolve(texts.map((_, i) => axis(i % 4))),
    );
    const cache = createEmbedCache(batch);
    const [a, b] = await cache.vectors(['one two three', 'four five six']);
    expect(a).toEqual(axis(0));
    expect(b).toEqual(axis(1));
    await cache.vectors(['four five six', 'one two three']);
    expect(batch).toHaveBeenCalledTimes(1);
    const failing = createEmbedCache(() => Promise.reject(new Error('down')));
    await expect(failing.vectors(['x y z'])).rejects.toThrow('down');
    await expect(failing.vectors(['x y z'])).rejects.toThrow('down');
  });

  it('shares a running request and forgets on clear', async () => {
    let answer: (v: Float32Array[]) => void = () => undefined;
    const batch = vi.fn(
      () =>
        new Promise<Float32Array[]>((resolve) => {
          answer = resolve;
        }),
    );
    const cache = createEmbedCache(batch);
    const first = cache.vectors(['a b c']);
    const second = cache.vectors(['a b c']);
    answer([axis(2)]);
    expect(await first).toEqual([axis(2)]);
    expect(await second).toEqual([axis(2)]);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(cache.size()).toBe(1);
    cache.clear();
    expect(cache.size()).toBe(0);
  });

  it('keeps at most its limit, dropping the oldest', async () => {
    const cache = createEmbedCache(
      (texts) => Promise.resolve(texts.map(() => axis(0))),
      2,
    );
    await cache.vectors(['a', 'b', 'c']);
    expect(cache.size()).toBe(2);
  });

  it('groups texts by characters', () => {
    expect(chunks(['aaaa', 'bb', 'cc', 'dddddd'], 6)).toEqual([
      ['aaaa', 'bb'],
      ['cc'],
      ['dddddd'],
    ]);
  });
});
