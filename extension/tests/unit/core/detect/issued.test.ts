import { describe, expect, it } from 'vitest';
import { withoutIssued } from '@/src/core/detect/issued.ts';
import type { Detection } from '@/src/shared/entities.ts';

const at = (text: string, value: string): Detection => {
  const start = text.indexOf(value);
  return {
    type: 'PERSON',
    subtype: null,
    country: null,
    start,
    end: start + value.length,
    value,
    confidence: 0.9,
    validated: false,
    source: 'dictionary',
    status: 'confirmed',
    alternatives: [],
  };
};

describe('withoutIssued', () => {
  const text = 'please email my colleague lucy huang and dana about it';

  it('drops a detection inside an issued stand-in, in any case', () => {
    expect(
      withoutIssued(text, [at(text, 'lucy'), at(text, 'dana')], ['Lucy Huang']),
    ).toEqual([at(text, 'dana')]);
  });

  it('keeps detections that only overlap or touch a stand-in', () => {
    const found = at(text, 'huang and dana');
    expect(withoutIssued(text, [found], ['Lucy Huang'])).toEqual([found]);
  });

  it('needs whole words in spaced scripts', () => {
    const glued = 'xlucy huangx';
    const found = at(glued, 'lucy');
    expect(withoutIssued(glued, [found], ['lucy huang'])).toEqual([found]);
  });

  it('matches inside unspaced scripts', () => {
    const zh = '请联系毛晓博先生';
    expect(withoutIssued(zh, [at(zh, '毛晓博')], ['毛晓博'])).toEqual([]);
  });
});
