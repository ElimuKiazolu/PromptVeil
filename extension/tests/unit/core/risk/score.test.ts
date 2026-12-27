import { describe, expect, it } from 'vitest';
import { directWeight, levelOf, scoreRisk } from '@/src/core/risk/score.ts';

describe('risk meter (TR-K1–K3)', () => {
  it('levels: low below 3, medium 3–5, high 6 or more', () => {
    expect(levelOf(0)).toBe('low');
    expect(levelOf(2)).toBe('low');
    expect(levelOf(3)).toBe('medium');
    expect(levelOf(5)).toBe('medium');
    expect(levelOf(6)).toBe('high');
  });

  it('scores nothing in an ordinary message', () => {
    expect(scoreRisk('Summarise this article about tides.', [], [])).toEqual({
      level: 'low',
      score: 0,
      clues: [],
    });
  });

  it('adds each quasi-identifier category once with its weight', () => {
    const text =
      "I'm a 34-year-old nurse who lives in Leeds; my sister works at St Mary's Hospital.";
    const risk = scoreRisk(text, [], []);
    expect(risk.clues).toEqual(['AGE', 'TOWN', 'EMPLOYER', 'JOB', 'FAMILY']);
    expect(risk.score).toBe(3 + 2 + 2 + 1 + 1);
    expect(risk.level).toBe('high');
  });

  it('counts nothing inside masked spans (the AI sees stand-ins there)', () => {
    const text = 'Write to Priya, 34 years old, in Leeds.';
    const age = text.indexOf('34 years old');
    const all = scoreRisk(text, [], []);
    const masked = scoreRisk(text, [{ start: age, end: age + 12 }], []);
    expect(all.clues).toContain('AGE');
    expect(masked.clues).not.toContain('AGE');
    expect(masked.score).toBe(all.score - 3);
  });

  it('counts direct identifiers sent as written, each type once', () => {
    const risk = scoreRisk(
      'Hello.',
      [],
      [{ type: 'EMAIL' }, { type: 'EMAIL' }],
    );
    expect(risk.score).toBe(3);
    expect(risk.clues).toEqual(['DIRECT']);
    expect(risk.level).toBe('medium');
  });

  it('adds the combination weight for name + ID + address as written', () => {
    const risk = scoreRisk(
      'Fill in the form.',
      [],
      [{ type: 'PERSON' }, { type: 'NATIONAL_ID' }, { type: 'ADDRESS' }],
    );
    expect(risk.score).toBe(2 + 4 + 3 + 2);
    expect(risk.clues).toEqual(['DIRECT', 'COMBINATION']);
    expect(risk.level).toBe('high');
  });

  it('weights identifiers by kind', () => {
    expect(directWeight('NATIONAL_ID')).toBe(4);
    expect(directWeight('CARD')).toBe(4);
    expect(directWeight('PHONE')).toBe(3);
    expect(directWeight('PERSON')).toBe(2);
    expect(directWeight('IP')).toBe(1);
  });

  it('finds dates, gender and conditions', () => {
    const risk = scoreRisk(
      'She is a woman with epilepsy; the appointment is on 12/03/2026.',
      [],
      [],
    );
    expect(risk.clues).toEqual(['DATE', 'GENDER', 'CONDITION']);
  });
});
