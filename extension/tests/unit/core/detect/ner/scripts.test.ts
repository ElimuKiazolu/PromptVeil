import { describe, expect, it } from 'vitest';
import { limitsFor, scriptOf } from '@/src/core/detect/ner/scripts.ts';
import type { NerModelInfo } from '@/src/shared/ner-model.ts';

const MODEL: NerModelInfo = {
  threshold: 0.6,
  possibleFrom: 0.2,
  byScript: {
    Devanagari: { threshold: 0.99, possibleFrom: 0.99 },
    Han: { threshold: 0.9, possibleFrom: 0.5 },
  },
};

describe('scriptOf', () => {
  it('names the script most letters are written in', () => {
    expect(scriptOf('Dana Whitfield')).toBe('Latin');
    expect(scriptOf('दुकान')).toBe('Devanagari');
    expect(scriptOf('公司')).toBe('Han');
    expect(scriptOf('مدرسة')).toBe('Arabic');
    expect(scriptOf('ร้านค้า')).toBe('Thai');
  });

  it('counts vowel signs with their letters, not as another script', () => {
    // Devanagari vowel signs are marks of the script itself.
    expect(scriptOf('किताब')).toBe('Devanagari');
    // Arabic short-vowel marks are "Inherited": skipped.
    expect(scriptOf('\u0645\u064E\u062F\u0652')).toBe('Arabic');
  });

  it('goes by the majority in mixed spans, ignoring digits and spaces', () => {
    expect(scriptOf('Acme 公司')).toBe('Latin');
    expect(scriptOf('A 公司有限')).toBe('Han');
    expect(scriptOf('2024 - ')).toBe('other');
  });

  it("calls letters of other scripts 'other'", () => {
    expect(scriptOf('Москва')).toBe('other');
    expect(scriptOf('')).toBe('other');
  });
});

describe('limitsFor', () => {
  it("uses the script's own limits at the model's threshold", () => {
    expect(limitsFor(MODEL, 'दुकान', 0.6)).toEqual({
      threshold: 0.99,
      possibleFrom: 0.99,
    });
    expect(limitsFor(MODEL, '公司', 0.6)).toEqual({
      threshold: 0.9,
      possibleFrom: 0.5,
    });
  });

  it("uses the model's own for other scripts", () => {
    const base = { threshold: 0.6, possibleFrom: 0.2 };
    expect(limitsFor(MODEL, 'Dana Whitfield', 0.6)).toEqual(base);
    expect(limitsFor(MODEL, 'مدرسة', 0.6)).toEqual(base);
    expect(limitsFor(MODEL, 'Москва', 0.6)).toEqual(base);
  });

  it('applies a threshold the user set to every script', () => {
    expect(limitsFor(MODEL, 'दुकान', 0.45)).toEqual({
      threshold: 0.45,
      possibleFrom: 0.2,
    });
    expect(limitsFor(MODEL, 'Dana Whitfield', 0.8)).toEqual({
      threshold: 0.8,
      possibleFrom: 0.2,
    });
  });

  it('works for models without per-script limits', () => {
    const plain: NerModelInfo = { threshold: 0.4, possibleFrom: 0.3 };
    expect(limitsFor(plain, '公司', 0.4)).toEqual({
      threshold: 0.4,
      possibleFrom: 0.3,
    });
  });
});
