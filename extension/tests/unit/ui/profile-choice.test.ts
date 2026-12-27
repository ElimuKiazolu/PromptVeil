import { describe, expect, it } from 'vitest';
import { weakerReasons } from '@/src/ui/pages/profile-choice.tsx';

describe('weakerReasons', () => {
  it('names weaker types, values and terms', () => {
    expect(weakerReasons(['EMAIL'], { values: 2, terms: 1 })).toEqual([
      'Email',
      '2 values on your lists',
      '1 custom term',
    ]);
  });

  it('is empty when nothing is weaker', () => {
    expect(weakerReasons([], { values: 0, terms: 0 })).toEqual([]);
  });

  it('asks when the rules could not be compared', () => {
    expect(weakerReasons([], null)).toEqual([
      'your value lists could not be compared',
    ]);
  });
});
