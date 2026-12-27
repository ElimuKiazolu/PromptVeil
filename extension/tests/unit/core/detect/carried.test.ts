import { describe, expect, it } from 'vitest';
import {
  findCarried,
  mergeCarried,
  type CarriedValue,
} from '@/src/core/detect/carried.ts';
import type { Detection } from '@/src/shared/entities.ts';

const COMMON = new Set(['harvest', 'union', 'will', 'mark']);
const options = { isCommonWord: (word: string) => COMMON.has(word) };

const value = (type: CarriedValue['type'], real: string): CarriedValue => ({
  type,
  subtype: null,
  country: null,
  real,
});

const spans = (text: string, values: CarriedValue[]) =>
  findCarried(text, values, options).map((d) => text.slice(d.start, d.end));

describe('findCarried', () => {
  it('finds a multi-word value in any case and spacing', () => {
    const v = [value('PERSON', 'Priya Venkataraman')];
    expect(spans('Ask priya  VENKATARAMAN about it.', v)).toEqual([
      'priya  VENKATARAMAN',
    ]);
    expect(spans("Priya Venkataraman's notes", v)).toEqual([
      'Priya Venkataraman',
    ]);
  });

  it('never matches inside a longer word', () => {
    const v = [value('ORG', 'Corvane Logistics')];
    expect(spans('XCorvane Logisticsy', v)).toEqual([]);
  });

  it('carries a single word only as written or in capitals', () => {
    const v = [value('ORG', 'Corvane')];
    expect(spans('Corvane and CORVANE', v)).toEqual(['Corvane', 'CORVANE']);
    expect(spans('corvane', v)).toEqual([]);
  });

  it('leaves "my union rep" alone after the charity Union was masked', () => {
    // "Union" is not on this test's common-word list as a capitalised word,
    // but lower case never matches a single word.
    const v = [value('ORG', 'Union')];
    expect(spans('my union rep called', v)).toEqual([]);
  });

  it("masks Union's annual report when Union is not a common word", () => {
    const words = { isCommonWord: () => false };
    const v = [value('ORG', 'Union')];
    const found = findCarried("Union's annual report", v, words);
    expect(found.map((d) => d.value)).toEqual(['Union']);
    expect(found[0]?.source).toBe('carried');
    expect(found[0]?.status).toBe('confirmed');
    expect(findCarried('my union rep', v, words).map((d) => d.value)).toEqual(
      [],
    );
  });

  it('skips single words that are common words or shorter than 4 letters', () => {
    expect(spans('Harvest is late', [value('ORG', 'Harvest')])).toEqual([]);
    expect(spans('Ada wrote', [value('PERSON', 'Ada')])).toEqual([]);
  });

  it('carries a common-word person only with a person cue right next to it', () => {
    const v = [value('PERSON', 'Mark')];
    expect(spans('Call Mark tomorrow.', v)).toEqual(['Mark']);
    expect(spans('cc: Mark and ask Mark', v)).toEqual(['Mark', 'Mark']);
    expect(spans("Mark's notes", v)).toEqual(['Mark']);
    // No cue, or not right next to it: the plain-word guard stays.
    expect(spans('Mark the date.', v)).toEqual([]);
    expect(spans('Call the Mark team', v)).toEqual([]);
    expect(spans('Recall Mark', v)).toEqual([]);
    expect(spans('Reminder Mark', v)).toEqual([]);
    // Still only as written, and only for persons.
    expect(spans('Call mark tomorrow', v)).toEqual([]);
    expect(spans('Call Harvest', [value('ORG', 'Harvest')])).toEqual([]);
  });

  it('keeps a value of the chat shown now to the old guard only (P8.6)', () => {
    // "mark" is an ordinary word, not a common one (as in the shipped lists).
    const words = {
      isCommonWord: (word: string) => word === 'hope',
      isOrdinaryWord: (word: string) => word === 'mark',
    };
    const find = (text: string, v: CarriedValue) =>
      findCarried(text, [v], words).map((d) => d.value);
    const here = { ...value('PERSON', 'Mark'), here: true };
    const elsewhere = value('PERSON', 'Mark');
    // Inside its own chat it is masked wherever it appears.
    expect(find('Mark the date.', here)).toEqual(['Mark']);
    expect(find("Mark said he'd come", here)).toEqual(['Mark']);
    // From another chat: only next to a person cue.
    expect(find('Mark the date.', elsewhere)).toEqual([]);
    expect(find('Call Mark tomorrow.', elsewhere)).toEqual(['Mark']);
    // A common word stays out in its own chat, as before; from another
    // chat a cue lets a person through.
    expect(
      find('Ask Hope about it', { ...value('PERSON', 'Hope'), here: true }),
    ).toEqual([]);
    expect(find('Ask Hope about it', value('PERSON', 'Hope'))).toEqual([
      'Hope',
    ]);
    expect(find('Remind Hope about it', value('PERSON', 'Hope'))).toEqual([
      'Hope',
    ]);
    expect(find('Hope you are well', value('PERSON', 'Hope'))).toEqual([]);
  });

  it('matches unspaced scripts anywhere', () => {
    const v = [value('PERSON', '王伟')];
    expect(spans('请联系王伟先生', v)).toEqual(['王伟']);
  });

  it('keeps the longest value and never overlaps', () => {
    const v = [value('ORG', 'Corvane'), value('ORG', 'Corvane Logistics')];
    expect(spans('Corvane Logistics and Corvane', v)).toEqual([
      'Corvane Logistics',
      'Corvane',
    ]);
  });
});

const detection = (
  start: number,
  end: number,
  source: Detection['source'],
  status: Detection['status'] = 'confirmed',
): Detection => ({
  type: 'PERSON',
  subtype: null,
  country: null,
  start,
  end,
  value: '',
  confidence: 1,
  validated: false,
  source,
  status,
  alternatives: [],
});

describe('mergeCarried', () => {
  it('replaces model, possible and kept spans it overlaps', () => {
    const merged = mergeCarried(
      [detection(0, 5, 'ner', 'possible'), detection(10, 12, 'ner')],
      [detection(0, 8, 'carried')],
    );
    expect(merged.map((d) => [d.start, d.source])).toEqual([
      [0, 'carried'],
      [10, 'ner'],
    ]);
  });

  it('gives way to a confirmed rule finding', () => {
    const merged = mergeCarried(
      [detection(0, 8, 'rule')],
      [detection(2, 6, 'carried')],
    );
    expect(merged.map((d) => d.source)).toEqual(['rule']);
  });
});
