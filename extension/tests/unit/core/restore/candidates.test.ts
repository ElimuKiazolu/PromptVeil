import { describe, expect, it } from 'vitest';
import {
  candidateKey,
  standInCandidates,
} from '@/src/core/restore/candidates.ts';

const none = (): boolean => false;

describe('stand-in candidates in a settled reply', () => {
  it('finds joined and written names, emails, numbers and codes', () => {
    const text =
      'Updated memory edith-gallacher.md. Dear Edith Gallacher, write to kai.hale@example.net or call 07700 900123; ref AB123456C.';
    expect(standInCandidates(text, none, 50)).toEqual([
      'kai.hale@example.net',
      'edith-gallacher',
      '07700 900123',
      'AB123456C',
      // "Edith Gallacher" has the key of edith-gallacher, asked once.
      'Dear Edith',
      'Dear Edith Gallacher',
    ]);
  });

  it('skips what the caller knows, repeats and short texts, and stops at the limit', () => {
    const text = 'Edith Gallacher and EDITH GALLACHER, edith-gallacher, Ab C';
    const known = new Set([candidateKey('Edith Gallacher')]);
    expect(standInCandidates(text, (key) => known.has(key), 50)).toEqual([]);
    expect(standInCandidates('Kai Brennan, Lea Monroe', none, 1)).toEqual([
      'Kai Brennan',
    ]);
  });

  it('keys texts as the vault does (case, spaces and - . / ( ) ignored)', () => {
    expect(candidateKey('Edith Gallacher')).toBe(
      candidateKey('edith-gallacher'),
    );
    expect(candidateKey('07700 900123')).toBe('07700900123');
  });
});
