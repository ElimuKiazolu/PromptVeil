import { describe, expect, it } from 'vitest';
import {
  CODE_WORDS,
  isWellFormedCustomStandIn,
} from '@/src/core/surrogate/custom.ts';
import {
  generateStandIn,
  isWellFormedStandIn,
} from '@/src/core/surrogate/engine.ts';
import type { StandInRequest } from '@/src/core/surrogate/types.ts';

function custom(value: string): StandInRequest {
  return {
    type: 'CUSTOM',
    subtype: null,
    country: null,
    value,
    normalised: value,
    dateOffsetDays: 40,
    number: 1,
    now: 0,
  };
}

const seed = (n: number): Uint8Array =>
  new Uint8Array(32).map((_, i) => (n * 7 + i) % 256);

describe('custom term stand-ins', () => {
  it('replaces words with code words in the same case shape', () => {
    for (let n = 0; n < 20; n += 1) {
      const out = generateStandIn(custom('Project Falcon'), seed(n), 0);
      expect(out).not.toBeNull();
      const [a, b] = (out?.value ?? '').split(' ');
      expect(CODE_WORDS.map((w) => w.toLowerCase())).toContain(
        a?.toLowerCase(),
      );
      expect(a?.[0]).toBe(a?.[0]?.toUpperCase());
      expect(b?.[0]).toBe(b?.[0]?.toUpperCase());
      expect(out?.value.toLowerCase()).not.toBe('project falcon');
    }
  });

  it('keeps digits as digits and capitals as capitals', () => {
    const out = generateStandIn(custom('ATLAS-7'), seed(3), 0)?.value ?? '';
    expect(out).toMatch(/^[A-Z]+-\d$/u);
  });

  it('turns an internal domain into a .example domain', () => {
    const out = generateStandIn(custom('corvane.internal'), seed(5), 0);
    expect(out?.value).toMatch(/^[a-z]+\.example$/u);
  });

  it('accepts any other text as well formed', () => {
    expect(isWellFormedCustomStandIn('Kestrel', 'Falcon')).toBe(true);
    expect(isWellFormedCustomStandIn('falcon', 'Falcon')).toBe(false);
    expect(isWellFormedCustomStandIn(' ', 'Falcon')).toBe(false);
    const request = custom('Falcon');
    const out = generateStandIn(request, seed(1), 0);
    expect(out === null || isWellFormedStandIn(request, out.value)).toBe(true);
  });
});
