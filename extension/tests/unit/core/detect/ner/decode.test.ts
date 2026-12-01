import { describe, expect, it } from 'vitest';
import { alignTokens } from '@/src/core/detect/ner/align.ts';
import {
  decodeEntities,
  NerDecodeError,
  type TokenPrediction,
} from '@/src/core/detect/ner/decode.ts';
import {
  entityTypeOf,
  NerLabelError,
  nerStatus,
  parseLabel,
  parseLabels,
} from '@/src/core/detect/ner/labels.ts';
import { characterVocab, LABELS, tokenize } from './wordpiece.ts';

const PARSED = parseLabels(LABELS);
const VOCAB = characterVocab([
  'Dana',
  'Whit',
  '##field',
  'works',
  'at',
  'Acme',
  'Ltd',
  'in',
  'York',
  'J',
  'Hale',
  'and',
  'Li',
]);

/** Decodes `text` with one label (and score) per token, given by name. */
function decode(text: string, labels: readonly (string | [string, number])[]) {
  const tokens = alignTokens(text, tokenize(VOCAB, text));
  const predictions: TokenPrediction[] = labels.map((entry) => {
    const [name, score] = typeof entry === 'string' ? [entry, 0.9] : entry;
    return { label: LABELS.indexOf(name), score };
  });
  return decodeEntities(text, tokens, predictions, PARSED).map((e) => ({
    kind: e.kind,
    text: text.slice(e.start, e.end),
    score: Number(e.score.toFixed(3)),
  }));
}

describe('labels', () => {
  it('parses B-/I- labels of the four classes and O', () => {
    expect(parseLabel('O')).toEqual({ position: 'O' });
    expect(parseLabel('B-PER')).toEqual({ position: 'B', kind: 'person' });
    expect(parseLabel('I-ORG')).toEqual({
      position: 'I',
      kind: 'organisation',
    });
    expect(parseLabel('B-LOC')).toEqual({ position: 'B', kind: 'location' });
    expect(parseLabel('I-MISC')).toEqual({ position: 'I', kind: 'misc' });
  });

  it('rejects labels of another model', () => {
    expect(() => parseLabel('B-DATE')).toThrow(NerLabelError);
    expect(() => parseLabel('PER')).toThrow(NerLabelError);
    expect(() => parseLabels([])).toThrow(NerLabelError);
    expect(() => parseLabels(['B-PER', 'I-PER'])).toThrow(NerLabelError);
  });

  it('masks people and organisations by type; places and MISC are hints only', () => {
    expect(entityTypeOf('person')).toBe('PERSON');
    expect(entityTypeOf('organisation')).toBe('ORG');
    expect(entityTypeOf('location')).toBeNull();
    expect(entityTypeOf('misc')).toBeNull();
  });

  it('uses the calibrated threshold (0.40) and possible band (from 0.30)', () => {
    expect(nerStatus(0.4)).toBe('confirmed');
    expect(nerStatus(0.3999)).toBe('possible');
    expect(nerStatus(0.3)).toBe('possible');
    expect(nerStatus(0.2999)).toBeNull();
  });
});

describe('decodeEntities', () => {
  it('groups B-/I- words into entities with exact spans', () => {
    // Dana Whit ##field works at Acme Ltd in York .
    expect(
      decode('Dana Whitfield works at Acme Ltd in York.', [
        'B-PER',
        'I-PER',
        'I-PER',
        'O',
        'O',
        'B-ORG',
        'I-ORG',
        'O',
        'B-LOC',
        'O',
      ]),
    ).toEqual([
      { kind: 'person', text: 'Dana Whitfield', score: 0.9 },
      { kind: 'organisation', text: 'Acme Ltd', score: 0.9 },
      { kind: 'location', text: 'York', score: 0.9 },
    ]);
  });

  it('labels a word by its first piece and scores by the mean of words', () => {
    expect(
      decode('Dana Whitfield', [
        ['B-PER', 0.8],
        ['I-PER', 0.6],
        ['O', 0.1],
      ]),
    ).toEqual([{ kind: 'person', text: 'Dana Whitfield', score: 0.7 }]);
  });

  it('starts a new entity at B- and at an I- that follows another class', () => {
    expect(decode('Dana Li', ['B-PER', 'B-PER'])).toEqual([
      { kind: 'person', text: 'Dana', score: 0.9 },
      { kind: 'person', text: 'Li', score: 0.9 },
    ]);
    expect(decode('Acme Li', ['B-ORG', 'I-PER'])).toEqual([
      { kind: 'organisation', text: 'Acme', score: 0.9 },
      { kind: 'person', text: 'Li', score: 0.9 },
    ]);
    // An I- with nothing open still starts an entity.
    expect(decode('at Li', ['O', 'I-PER'])).toEqual([
      { kind: 'person', text: 'Li', score: 0.9 },
    ]);
  });

  it('drops punctuation at the ends but keeps a full stop after a short word', () => {
    expect(decode('York, Li.', ['B-LOC', 'I-LOC', 'B-PER', 'I-PER'])).toEqual([
      { kind: 'location', text: 'York', score: 0.9 },
      { kind: 'person', text: 'Li.', score: 0.9 },
    ]);
    expect(decode('J. Hale', ['B-PER', 'I-PER', 'I-PER'])).toEqual([
      { kind: 'person', text: 'J. Hale', score: 0.9 },
    ]);
    expect(decode('Acme Ltd.', ['B-ORG', 'I-ORG', 'I-ORG'])).toEqual([
      { kind: 'organisation', text: 'Acme Ltd.', score: 0.9 },
    ]);
    expect(decode('Whitfield.', ['B-PER', 'I-PER', 'I-PER'])).toEqual([
      { kind: 'person', text: 'Whitfield', score: 0.9 },
    ]);
    expect(decode(', .', ['B-PER', 'I-PER'])).toEqual([]);
  });

  it('fails on a prediction count or label it cannot read', () => {
    const text = 'Dana';
    const tokens = alignTokens(text, ['Dana']);
    expect(() => decodeEntities(text, tokens, [], PARSED)).toThrow(
      NerDecodeError,
    );
    expect(() =>
      decodeEntities(text, tokens, [{ label: 99, score: 0.9 }], PARSED),
    ).toThrow(NerDecodeError);
    expect(() =>
      decodeEntities(text, tokens, [{ label: 1, score: Number.NaN }], PARSED),
    ).toThrow(NerDecodeError);
  });
});
