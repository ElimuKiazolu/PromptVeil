import { describe, expect, it } from 'vitest';
import { sentenceBoundaries } from '@/src/core/detect/ner/sentences.ts';

function sentences(text: string): string[] {
  const cuts = [0, ...sentenceBoundaries(text), text.length];
  return cuts.slice(1).map((end, i) => text.slice(cuts[i], end).trim());
}

describe('sentenceBoundaries', () => {
  it('splits after full stops, question and exclamation marks', () => {
    expect(sentences('Dana lives in York. Is Li there? Yes!  Good.')).toEqual([
      'Dana lives in York.',
      'Is Li there?',
      'Yes!',
      'Good.',
    ]);
  });

  it('keeps abbreviations and initials inside the sentence', () => {
    expect(
      sentences(
        'Dr. Dana Whitfield met J. R. Hale of Acme Ltd. in York. Then she left.',
      ),
    ).toEqual([
      'Dr. Dana Whitfield met J. R. Hale of Acme Ltd. in York.',
      'Then she left.',
    ]);
  });

  it('includes closing quotes and brackets with the sentence', () => {
    expect(sentences('She said "Call Dana." (Later.) Done')).toEqual([
      'She said "Call Dana."',
      '(Later.)',
      'Done',
    ]);
  });

  it('does not split inside numbers, emails or URLs', () => {
    expect(
      sentences(
        'Pay 3.50 to dana.whitfield@example.com via example.org/x now.',
      ),
    ).toEqual([
      'Pay 3.50 to dana.whitfield@example.com via example.org/x now.',
    ]);
  });

  it('splits at line breaks and after CJK full stops', () => {
    expect(sentences('Dear Dana\nThanks\n\nLi')).toEqual([
      'Dear Dana',
      'Thanks',
      '',
      'Li',
    ]);
    expect(sentences('李文浩来了。他很好')).toEqual(['李文浩来了。', '他很好']);
  });

  it('returns no boundary at the very start or end', () => {
    expect(sentenceBoundaries('Done.')).toEqual([]);
    expect(sentenceBoundaries('')).toEqual([]);
  });
});
