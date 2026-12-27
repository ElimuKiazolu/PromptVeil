import { describe, expect, it } from 'vitest';
import { findTerms, withTerms } from '@/src/core/policy/terms.ts';
import type { ValuePolicy } from '@/src/core/policy/types.ts';
import type { Detection } from '@/src/shared/entities.ts';

function term(value: string, fields: Partial<ValuePolicy> = {}): ValuePolicy {
  return {
    id: value,
    list: 'always_mask',
    type: 'CUSTOM',
    subtype: null,
    value,
    normalised: value,
    scope: 'everywhere',
    profile: null,
    standIn: null,
    match: 'word',
    createdAt: 1,
    ...fields,
  };
}

function found(start: number, end: number, value: string): Detection {
  return {
    type: 'ORG',
    subtype: null,
    country: null,
    start,
    end,
    value,
    confidence: 0.9,
    validated: false,
    source: 'ner',
    status: 'confirmed',
    alternatives: [],
  };
}

describe('custom terms (F6)', () => {
  it('matches whole words in any case by default', () => {
    const hits = findTerms('Project falcon ships; falconry is not it.', [
      term('Project Falcon'),
    ]);
    expect(hits.map((hit) => [hit.start, hit.end])).toEqual([[0, 14]]);
    expect(findTerms('the falcons', [term('falcon')])).toEqual([]);
  });

  it('matches the exact case when asked', () => {
    const rule = term('Atlas', { match: 'case' });
    expect(findTerms('atlas and Atlas', [rule]).map((h) => h.start)).toEqual([
      10,
    ]);
  });

  it('takes the longest term first and never overlaps', () => {
    const hits = findTerms('Falcon Two launches', [
      term('Falcon'),
      term('Falcon Two'),
    ]);
    expect(hits.map((h) => h.term.value)).toEqual(['Falcon Two']);
  });

  it('matches internal domains and terms with punctuation', () => {
    const text = 'see wiki.corvane.internal for it';
    const hits = findTerms(text, [term('corvane.internal')]);
    expect(hits.map((h) => text.slice(h.start, h.end))).toEqual([
      'corvane.internal',
    ]);
  });

  it('adds always terms as confirmed custom detections that win overlaps', () => {
    const text = 'Ask Corvane Logistics about Falcon.';
    const result = withTerms(
      text,
      [found(4, 21, 'Corvane Logistics')],
      [term('Falcon'), term('Corvane', { type: 'ORG' })],
      [],
    );
    expect(result.map((d) => [d.value, d.source, d.status])).toEqual([
      ['Corvane', 'custom', 'confirmed'],
      ['Falcon', 'custom', 'confirmed'],
    ]);
  });

  it('removes detections inside never terms', () => {
    const text = 'Ask Corvane Logistics today.';
    const result = withTerms(
      text,
      [found(4, 21, 'Corvane Logistics')],
      [],
      [term('Corvane Logistics', { list: 'never_mask', type: 'ORG' })],
    );
    expect(result).toEqual([]);
  });
});
