import { describe, expect, it } from 'vitest';
import type { ReviewItem, ReviewRequest } from '@/src/core/review/types.ts';
import {
  answerOf,
  choicesFor,
  CHOICES,
  initialModel,
  partlyHidden,
  previewPieces,
  rulesOf,
  scopesFor,
  sendBlocker,
  withRow,
} from '@/src/ui/review/model.ts';

/** Fictional values. */
const TEXT = 'Mail robin_hale@example.com and thank Barack Obama.';

function item(
  key: string,
  value: string,
  status: ReviewItem['status'],
  standIn: string,
): ReviewItem {
  return {
    key,
    item: {
      type: key === 'e' ? 'EMAIL' : 'PERSON',
      subtype: null,
      country: null,
      value,
      normalised: value.toLowerCase(),
    },
    status,
    reason: 'rule',
    standIn,
    existing: false,
    count: 1,
  };
}

const REQUEST: ReviewRequest = {
  text: TEXT,
  items: [
    item('e', 'robin_hale@example.com', 'confirmed', 'kai.ross@example.net'),
    item('n', 'Barack Obama', 'kept', 'Hazel Fisher'),
  ],
  spans: [
    { start: 5, end: 27, key: 'e' },
    { start: 38, end: 50, key: 'n' },
  ],
  requested: true,
};

describe('the Review panel model', () => {
  it('starts with masked values masked and kept names as written', () => {
    const model = initialModel(REQUEST);
    expect(model.rows.map((row) => row.choice)).toEqual(['mask', 'release']);
    expect([...answerOf(model).choices.entries()]).toEqual([
      ['e', { action: 'mask' }],
      ['n', { action: 'release' }],
    ]);
    expect(rulesOf(model)).toEqual([]);
  });

  it('shows what the AI receives, following the choices', () => {
    let model = initialModel(REQUEST);
    expect(
      previewPieces(model)
        .map((piece) => piece.text)
        .join(''),
    ).toBe('Mail kai.ross@example.net and thank Barack Obama.');
    model = withRow(model, 'n', { choice: 'always' });
    expect(
      previewPieces(model)
        .filter((piece) => piece.standIn)
        .map((piece) => piece.text),
    ).toEqual(['kai.ross@example.net', 'Hazel Fisher']);
  });

  it('makes always, never and own rules with their scope', () => {
    let model = initialModel(REQUEST);
    model = withRow(model, 'e', {
      choice: 'own',
      own: ' dana@example.org ',
      check: { errors: [], warnings: [] },
      scope: 'claude',
    });
    model = withRow(model, 'n', { choice: 'never' });
    expect(rulesOf(model)).toEqual([
      expect.objectContaining({
        list: 'always_mask',
        standIn: 'dana@example.org',
        scope: 'claude',
        value: 'robin_hale@example.com',
      }),
      expect.objectContaining({
        list: 'never_mask',
        standIn: null,
        scope: 'everywhere',
        value: 'Barack Obama',
      }),
    ]);
    expect(answerOf(model).choices.get('e')).toEqual({
      action: 'mask',
      standIn: 'dana@example.org',
    });
    expect(answerOf(model).choices.get('n')).toEqual({ action: 'release' });
  });

  it('blocks Send while an own stand-in is missing or refused', () => {
    let model = withRow(initialModel(REQUEST), 'e', { choice: 'own' });
    expect(sendBlocker(model)).not.toBeNull();
    model = withRow(model, 'e', {
      own: 'x@gmail.com',
      check: { errors: ['email-deliverable'], warnings: [] },
    });
    expect(sendBlocker(model)).not.toBeNull();
    model = withRow(model, 'e', {
      own: 'x@example.org',
      check: { errors: [], warnings: ['looks-issued'] },
    });
    expect(sendBlocker(model)).toBeNull();
  });

  it('hides values partly, keeping an email domain', () => {
    expect(partlyHidden('robin_hale@example.com')).toBe('ro•••le@example.com');
    expect(partlyHidden('0612345678')).toBe('06•••78');
    expect(partlyHidden('Kai')).toBe('•••');
    expect(partlyHidden('李国强先生')).toBe('李国•••先生');
  });

  it('offers every site or this one', () => {
    expect(scopesFor('gemini')).toEqual(['everywhere', 'gemini']);
  });
});

describe('sentences about a concept in the panel (FB-1.4)', () => {
  const sentence = 'Mail robin_hale@example.com about my scan.';
  const concept: ReviewItem = {
    key: 'c',
    item: {
      type: 'CONCEPT',
      subtype: null,
      country: null,
      value: sentence,
      normalised: sentence,
    },
    status: 'possible',
    reason: 'concept',
    standIn: '[a private health matter]',
    existing: false,
    count: 1,
    concept: 'c-health',
  };
  const email = item(
    'e',
    'robin_hale@example.com',
    'confirmed',
    'kai.ross@example.net',
  );
  const request: ReviewRequest = {
    text: sentence,
    items: [concept, email],
    spans: [
      { start: 0, end: sentence.length, key: 'c' },
      { start: 5, end: 27, key: 'e' },
    ],
    requested: false,
  };

  it('offers only masking or sending as written', () => {
    expect(choicesFor(concept)).toEqual(['mask', 'release']);
    expect(choicesFor(email)).toEqual(CHOICES);
  });

  it('previews the sentence masked whole, or its values masked inside it', () => {
    const model = initialModel(request);
    expect(
      previewPieces(model)
        .map((piece) => piece.text)
        .join(''),
    ).toBe('[a private health matter]');
    const released = withRow(model, 'c', { choice: 'release' });
    expect(
      previewPieces(released)
        .map((piece) => piece.text)
        .join(''),
    ).toBe('Mail kai.ross@example.net about my scan.');
  });
});
