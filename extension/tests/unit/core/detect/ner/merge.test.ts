import { describe, expect, it } from 'vitest';
import { NER_POSSIBLE_FROM } from '@/src/core/detect/ner/labels.ts';
import { mergeNer } from '@/src/core/detect/ner/merge.ts';
import type { NerSpan } from '@/src/core/detect/ner/run.ts';
import {
  createPublicNames,
  parsePublicNameList,
} from '@/src/core/detect/public-names.ts';
import type { Detection, EntityType } from '@/src/shared/entities.ts';

const ALL: ReadonlySet<EntityType> = new Set<EntityType>([
  'PERSON',
  'ORG',
  'ADDRESS',
  'EMAIL',
  'PHONE',
]);

function span(
  text: string,
  value: string,
  kind: NerSpan['kind'],
  score = 0.95,
): NerSpan {
  const start = text.indexOf(value);
  if (start === -1) throw new Error(`no ${value}`);
  return { start, end: start + value.length, kind, score };
}

function emailRule(text: string, value: string): Detection {
  const start = text.indexOf(value);
  return {
    type: 'EMAIL',
    subtype: null,
    country: null,
    start,
    end: start + value.length,
    value,
    confidence: 0.99,
    validated: true,
    source: 'rule',
    status: 'confirmed',
    alternatives: [],
  };
}

const summary = (found: readonly Detection[]) =>
  found.map((d) => `${d.type}:${d.status}${d.kept ? ':kept' : ''}:${d.value}`);

describe('mergeNer', () => {
  it('confirms people and organisations at the threshold, possible below it', () => {
    const text = 'Dana Whitfield joined Acme Logistics with Ola Brennan.';
    const found = mergeNer(
      text,
      [],
      [
        span(text, 'Dana Whitfield', 'person', 0.6),
        span(text, 'Acme Logistics', 'organisation', 0.95),
        span(text, 'Ola Brennan', 'person', 0.59),
      ],
      { threshold: 0.6, entityTypes: ALL, publicNames: null },
    );
    expect(summary(found)).toEqual([
      'PERSON:confirmed:Dana Whitfield',
      'ORG:confirmed:Acme Logistics',
      'PERSON:possible:Ola Brennan',
    ]);
  });

  it('drops spans below the possible band', () => {
    const text = 'Dana Whitfield met Ola Brennan.';
    const found = mergeNer(
      text,
      [],
      [
        span(text, 'Dana Whitfield', 'person', NER_POSSIBLE_FROM + 0.05),
        span(text, 'Ola Brennan', 'person', NER_POSSIBLE_FROM - 0.01),
      ],
      { threshold: 0.9, entityTypes: ALL, publicNames: null },
    );
    expect(summary(found)).toEqual(['PERSON:possible:Dana Whitfield']);
  });

  it('lets rules win: a span overlapping a rule finding is dropped', () => {
    const text = 'Write to dana.whitfield@example.com today.';
    const found = mergeNer(
      text,
      [emailRule(text, 'dana.whitfield@example.com')],
      [span(text, 'dana.whitfield', 'person')],
      { threshold: 0.6, entityTypes: ALL, publicNames: null },
    );
    expect(summary(found)).toEqual([
      'EMAIL:confirmed:dana.whitfield@example.com',
    ]);
  });

  it('builds addresses from street evidence and places; a name inside is part of it; places alone are hints', () => {
    const text =
      'Dana lives at 12 Lincoln Avenue, Springfield and visits Leeds.';
    const found = mergeNer(
      text,
      [],
      [
        span(text, 'Dana', 'person'),
        span(text, 'Lincoln', 'person'),
        span(text, 'Springfield', 'location'),
        span(text, 'Leeds', 'location'),
      ],
      { threshold: 0.6, entityTypes: ALL, publicNames: null },
    );
    expect(summary(found)).toEqual([
      'PERSON:confirmed:Dana',
      'ADDRESS:confirmed:12 Lincoln Avenue, Springfield',
    ]);
  });

  const LABELS = {
    words: new Set(['ni', 'ni number', 'number', 'cpf', 'union', 'unionpay']),
    phrases: ['ni number'],
  };

  it('drops a label word used as a label: next to a rule value, or in a longer phrase', () => {
    // The model reads "NI" in "NI number" as an organisation.
    const text = 'NI number AB 12 34 56 C and my CPF 390.533.447-05.';
    const nino = {
      ...emailRule(text, 'AB 12 34 56 C'),
      type: 'NATIONAL_ID' as const,
    };
    const cpf = {
      ...emailRule(text, '390.533.447-05'),
      type: 'NATIONAL_ID' as const,
    };
    const found = mergeNer(
      text,
      [nino, cpf],
      [span(text, 'NI', 'organisation'), span(text, 'CPF', 'organisation')],
      { threshold: 0.4, entityTypes: ALL, publicNames: null, labels: LABELS },
    );
    expect(found.map((d) => d.type)).toEqual(['NATIONAL_ID', 'NATIONAL_ID']);
    // The phrase alone, with no value after it, still reads as a label.
    const phrase = 'Where do I find my NI number?';
    expect(
      mergeNer(phrase, [], [span(phrase, 'NI', 'organisation')], {
        threshold: 0.4,
        entityTypes: ALL,
        publicNames: null,
        labels: LABELS,
      }),
    ).toEqual([]);
  });

  it('keeps a label word used as a name: "I work at Union, a charity in Leeds"', () => {
    const text = 'I work at Union, a charity in Leeds, with Dana Whitfield.';
    const found = mergeNer(
      text,
      [],
      [
        span(text, 'Union', 'organisation'),
        span(text, 'Dana Whitfield', 'person'),
      ],
      { threshold: 0.4, entityTypes: ALL, publicNames: null, labels: LABELS },
    );
    expect(summary(found)).toEqual([
      'ORG:confirmed:Union',
      'PERSON:confirmed:Dana Whitfield',
    ]);
  });

  it('detects only the types switched on, and never MISC', () => {
    const text = 'Dana Whitfield, a Kenyan engineer, works at Acme Logistics.';
    const found = mergeNer(
      text,
      [],
      [
        span(text, 'Dana Whitfield', 'person'),
        span(text, 'Kenyan', 'misc'),
        span(text, 'Acme Logistics', 'organisation'),
      ],
      {
        threshold: 0.6,
        entityTypes: new Set<EntityType>(['ORG']),
        publicNames: null,
      },
    );
    expect(summary(found)).toEqual(['ORG:confirmed:Acme Logistics']);
  });

  it('marks public names kept when a list is given', async () => {
    // A well-known organisation, only to test the public-name rule.
    const text = 'Dana Whitfield works at Google.';
    const publicNames = await createPublicNames(
      parsePublicNameList({
        version: 1,
        people: [],
        organisations: ['google'],
      }),
    );
    const found = mergeNer(
      text,
      [],
      [
        span(text, 'Dana Whitfield', 'person'),
        span(text, 'Google', 'organisation'),
      ],
      { threshold: 0.6, entityTypes: ALL, publicNames },
    );
    expect(summary(found)).toEqual([
      'PERSON:confirmed:Dana Whitfield',
      'ORG:confirmed:kept:Google',
    ]);
  });

  it("applies the model's per-script limits at its threshold", () => {
    const model = {
      threshold: 0.6,
      possibleFrom: 0.2,
      byScript: { Devanagari: { threshold: 0.95, possibleFrom: 0.95 } },
    };
    const text = 'Dana Whitfield ने दुकान खोली और किताब पढ़ी।';
    const spans = [
      span(text, 'Dana Whitfield', 'person', 0.7),
      span(text, 'दुकान', 'person', 0.9),
      span(text, 'किताब', 'person', 0.97),
    ];
    expect(
      summary(
        mergeNer(text, [], spans, {
          threshold: 0.6,
          entityTypes: ALL,
          publicNames: null,
          model,
        }),
      ),
    ).toEqual(['PERSON:confirmed:Dana Whitfield', 'PERSON:confirmed:किताब']);
    // A threshold the user chose applies to every script.
    expect(
      summary(
        mergeNer(text, [], spans, {
          threshold: 0.65,
          entityTypes: ALL,
          publicNames: null,
          model,
        }),
      ),
    ).toEqual([
      'PERSON:confirmed:Dana Whitfield',
      'PERSON:confirmed:दुकान',
      'PERSON:confirmed:किताब',
    ]);
  });
});
