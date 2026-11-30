import { describe, expect, it } from 'vitest';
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

  it('drops a name or organisation that is only a label of a rule value', () => {
    // The model reads "NI" in "NI number" as an organisation.
    const text = 'NI number AB 12 34 56 C, CPF too, for Dana Whitfield.';
    const found = mergeNer(
      text,
      [],
      [
        span(text, 'NI', 'organisation'),
        span(text, 'CPF', 'organisation'),
        span(text, 'Dana Whitfield', 'person'),
      ],
      {
        threshold: 0.6,
        entityTypes: ALL,
        publicNames: null,
        labels: new Set(['ni', 'ni number', 'cpf']),
      },
    );
    expect(summary(found)).toEqual(['PERSON:confirmed:Dana Whitfield']);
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
});
