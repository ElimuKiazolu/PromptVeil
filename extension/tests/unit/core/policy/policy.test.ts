import { describe, expect, it } from 'vitest';
import {
  alwaysValues,
  applyPolicies,
  isAlwaysMasked,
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
