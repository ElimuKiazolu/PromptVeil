import { describe, expect, it } from 'vitest';
import { weakerRules, type ModeOf } from '@/src/core/policy/compare.ts';
import type { ValuePolicy } from '@/src/core/policy/types.ts';
import type { TypePolicyMode } from '@/src/shared/settings.ts';

let next = 0;
/** Fictional values only. */
function rule(fields: Partial<ValuePolicy>): ValuePolicy {
  next += 1;
  const value = fields.value ?? 'robin_hale@example.com';
  return {
    id: `r${next.toString()}`,
    list: 'always_mask',
    type: 'EMAIL',
    subtype: null,
    value,
    normalised: value,
    scope: 'everywhere',
    profile: null,
    standIn: null,
    match: 'word',
    createdAt: next,
    ...fields,
  };
}

const modes =
  (map: Partial<Record<string, TypePolicyMode>> = {}): ModeOf =>
  (type) =>
    map[type] ?? 'all';

const personal = { id: 'personal', modeOf: modes() };
const work = (map?: Partial<Record<string, TypePolicyMode>>) => ({
  id: 'work-acme',
  modeOf: modes(map),
});

describe('weakerRules', () => {
  it('counts a never-mask value the new profile adds', () => {
    const rules = [rule({ list: 'never_mask', profile: 'work-acme' })];
    expect(weakerRules(rules, 'chatgpt', personal, work())).toEqual({
      values: 1,
      terms: 0,
    });
    expect(weakerRules(rules, 'chatgpt', work(), personal)).toEqual({
      values: 0,
      terms: 0,
    });
  });

  it('counts always-mask values and terms the new profile lacks', () => {
    const rules = [
      rule({ profile: 'personal' }),
      rule({ type: 'CUSTOM', value: 'Project Saltmarsh', profile: 'personal' }),
    ];
    expect(weakerRules(rules, 'chatgpt', personal, work())).toEqual({
      values: 1,
      terms: 1,
    });
  });

  it("counts a value an 'only' type no longer lists", () => {
    const rules = [rule({ profile: 'personal' })];
    const from = { id: 'personal', modeOf: modes({ EMAIL: 'only' }) };
    expect(
      weakerRules(rules, 'chatgpt', from, work({ EMAIL: 'only' })),
    ).toEqual({ values: 1, terms: 0 });
  });

  it('leaves out values of a type that is already weaker, rules of every profile and other sites', () => {
    const rules = [
      rule({ profile: 'personal' }),
      rule({ value: 'kai@example.org', list: 'never_mask' }),
      rule({
        value: 'sam@example.net',
        list: 'never_mask',
        profile: 'work-acme',
        scope: 'claude',
      }),
    ];
    expect(
      weakerRules(rules, 'chatgpt', personal, work({ EMAIL: 'off' })),
    ).toEqual({ values: 0, terms: 0 });
    expect(weakerRules(rules.slice(1), 'chatgpt', personal, work())).toEqual({
      values: 0,
      terms: 0,
    });
  });

  it('counts a term the new profile sends as written', () => {
    const rules = [
      rule({
        type: 'CUSTOM',
        value: 'Ashcombe Freight Ltd',
        list: 'never_mask',
        profile: 'work-acme',
      }),
    ];
    expect(weakerRules(rules, 'chatgpt', personal, work())).toEqual({
      values: 0,
      terms: 1,
    });
  });
});
