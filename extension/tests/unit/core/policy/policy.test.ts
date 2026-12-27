import { describe, expect, it } from 'vitest';
import {
  alwaysValues,
  applyPolicies,
  isAlwaysMasked,
  isLetThrough,
} from '@/src/core/policy/apply.ts';
import { PolicyIndex, type ValuePolicy } from '@/src/core/policy/types.ts';
import type { Detection } from '@/src/shared/entities.ts';

function rule(fields: Partial<ValuePolicy>): ValuePolicy {
  return {
    id: 'r1',
    list: 'always_mask',
    type: 'PERSON',
    subtype: null,
    value: 'Priya Venkataraman',
    normalised: 'priya venkataraman',
    scope: 'everywhere',
    profile: null,
    standIn: null,
    match: 'word',
    createdAt: 1,
    ...fields,
  };
}

function found(fields: Partial<Detection>): Detection {
  return {
    type: 'PERSON',
    subtype: null,
    country: null,
    start: 0,
    end: 18,
    value: 'Priya Venkataraman',
    confidence: 0.35,
    validated: false,
    source: 'ner',
    status: 'possible',
    alternatives: [],
    ...fields,
  };
}

const lower = (detection: Detection): string => detection.value.toLowerCase();

describe('PolicyIndex', () => {
  it('takes a site rule over an everywhere rule for the same value', () => {
    const index = new PolicyIndex(
      [
        rule({ id: 'a', list: 'never_mask' }),
        rule({ id: 'b', scope: 'claude' }),
      ],
      'claude',
    );
    expect(index.find('PERSON', 'priya venkataraman')?.id).toBe('b');
    expect(
      new PolicyIndex(
        [
          rule({ id: 'a', list: 'never_mask' }),
          rule({ id: 'b', scope: 'claude' }),
        ],
        'chatgpt',
      ).find('PERSON', 'priya venkataraman')?.id,
    ).toBe('a');
  });

  it('ignores rules of other sites and of work profiles', () => {
    const index = new PolicyIndex(
      [rule({ scope: 'gemini' }), rule({ id: 'p', profile: 'work' })],
      'chatgpt',
    );
    expect(index.size).toBe(0);
  });

  it('keeps rules apart by type', () => {
    const index = new PolicyIndex([rule({ type: 'ORG' })], 'chatgpt');
    expect(index.find('PERSON', 'priya venkataraman')).toBeUndefined();
    expect(index.find('ORG', 'priya venkataraman')?.type).toBe('ORG');
  });
});

describe('PolicyIndex with work profiles (FB-1.3)', () => {
  it('applies rules of every profile and of the active one only', () => {
    const rules = [
      rule({ id: 'all', normalised: 'a' }),
      rule({ id: 'work', normalised: 'b', profile: 'work-acme' }),
      rule({ id: 'personal', normalised: 'c', profile: 'personal' }),
    ];
    const work = new PolicyIndex(rules, 'chatgpt', 'work-acme');
    expect(
      work
        .all()
        .map((r) => r.id)
        .sort(),
    ).toEqual(['all', 'work']);
    const personal = new PolicyIndex(rules, 'chatgpt', 'personal');
    expect(
      personal
        .all()
        .map((r) => r.id)
        .sort(),
    ).toEqual(['all', 'personal']);
  });

  it("takes the profile's own rule over a rule of every profile", () => {
    const index = new PolicyIndex(
      [
        rule({ id: 'everyone', list: 'never_mask', scope: 'chatgpt' }),
        rule({ id: 'work', list: 'always_mask', profile: 'work-acme' }),
      ],
      'chatgpt',
      'work-acme',
    );
    expect(index.find('PERSON', 'priya venkataraman')?.id).toBe('work');
  });

  it('lists custom terms: type CUSTOM or exact case', () => {
    const index = new PolicyIndex(
      [
        rule({ id: 't1', type: 'CUSTOM', normalised: 'falcon' }),
        rule({ id: 't2', match: 'case', normalised: 'atlas' }),
        rule({ id: 'v1', normalised: 'other' }),
        rule({
          id: 'n1',
          type: 'CUSTOM',
          normalised: 'acme',
          list: 'never_mask',
        }),
      ],
      'chatgpt',
    );
    expect(
      index
        .terms('always_mask')
        .map((r) => r.id)
        .sort(),
    ).toEqual(['t1', 't2']);
    expect(index.terms('never_mask').map((r) => r.id)).toEqual(['n1']);
  });
});

describe('applyPolicies', () => {
  it('drops a never-mask value and counts it', () => {
    const index = new PolicyIndex([rule({ list: 'never_mask' })], 'chatgpt');
    const out = applyPolicies([found({ status: 'confirmed' })], index, lower);
    expect(out.detections).toEqual([]);
    expect(out.released).toBe(1);
  });

  it('confirms an always-mask value that was possible or kept', () => {
    const index = new PolicyIndex([rule({})], 'chatgpt');
    const out = applyPolicies(
      [found({}), found({ status: 'confirmed', kept: 'public-name' })],
      index,
      lower,
    );
    expect(out.detections.map((d) => [d.status, d.kept])).toEqual([
      ['confirmed', undefined],
      ['confirmed', undefined],
    ]);
    expect(isAlwaysMasked(found({}), index, lower)).toBe(true);
  });

  it('leaves other values alone', () => {
    const index = new PolicyIndex([rule({})], 'chatgpt');
    const other = found({ value: 'Dana Reed', end: 9 });
    expect(applyPolicies([other], index, lower).detections).toEqual([other]);
  });

  it('gives always values to the carry-over finder as values of the chat shown', () => {
    const index = new PolicyIndex(
      [
        rule({}),
        rule({ id: 'n', list: 'never_mask', value: 'X Y', normalised: 'x y' }),
      ],
      'chatgpt',
    );
    expect(alwaysValues(index)).toEqual([
      {
        type: 'PERSON',
        subtype: null,
        country: null,
        real: 'Priya Venkataraman',
        here: true,
      },
    ]);
  });
});

describe('per-type policies (FB-1)', () => {
  const email = (value: string): Detection =>
    found({ type: 'EMAIL', value, status: 'confirmed', source: 'rule' });
  const index = new PolicyIndex(
    [
      rule({
        type: 'EMAIL',
        value: 'a@example.com',
        normalised: 'a@example.com',
      }),
      rule({
        id: 'n',
        type: 'EMAIL',
        list: 'never_mask',
        value: 'b@example.com',
        normalised: 'b@example.com',
      }),
    ],
    'chatgpt',
  );
  const both = [
    email('a@example.com'),
    email('b@example.com'),
    email('c@example.com'),
  ];
  const kept = (mode: 'all' | 'only' | 'except' | 'off') =>
    applyPolicies(both, index, lower, () => mode).detections.map(
      (d) => d.value,
    );

  it('masks all but the never list in "all" and "except"', () => {
    expect(kept('all')).toEqual(['a@example.com', 'c@example.com']);
    expect(kept('except')).toEqual(['a@example.com', 'c@example.com']);
  });

  it('masks only the always list in "only"', () => {
    expect(kept('only')).toEqual(['a@example.com']);
  });

  it('masks nothing of a type that is off, not even listed values', () => {
    expect(kept('off')).toEqual([]);
  });

  it('tells the net the same values go out as written', () => {
    expect(isLetThrough('EMAIL', 'c@example.com', 'only', index)).toBe(true);
    expect(isLetThrough('EMAIL', 'a@example.com', 'only', index)).toBe(false);
    expect(isLetThrough('EMAIL', 'a@example.com', 'off', index)).toBe(true);
    expect(isLetThrough('EMAIL', 'b@example.com', 'all', index)).toBe(true);
    expect(isLetThrough('EMAIL', 'c@example.com', 'all', index)).toBe(false);
  });
});
