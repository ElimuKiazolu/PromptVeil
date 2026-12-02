import { describe, expect, it } from 'vitest';
import { normaliseReal } from '@/src/core/detect/normal-form.ts';
import {
  createPipeline,
  MASKABLE_TYPES,
  maskedBefore,
  needsMasking,
  type CommittedValue,
  type IssuedValue,
  type IssueVault,
  type PipelineReport,
  type Rewrite,
} from '@/src/core/pipeline.ts';
import type { Detection, EntityType } from '@/src/shared/entities.ts';
import { testEngine } from '../word-lists.ts';

/** Fictional names and address; "Google" only to test the public-name rule. */
const PROMPT =
  'Dana Whitfield of Acme Logistics lives at 12 Baker Street, London NW1 6XE. She uses Google.';

function found(
  type: EntityType,
  value: string,
  options: Partial<Detection> = {},
): Detection {
  const start = PROMPT.indexOf(value);
  if (start === -1) throw new Error(`no ${value}`);
  return {
    type,
    subtype: null,
    country: null,
    start,
    end: start + value.length,
    value,
    confidence: 0.95,
    validated: false,
    source: 'ner',
    status: 'confirmed',
    alternatives: [],
    ...options,
  };
}

const DETECTIONS: Detection[] = [
  found('PERSON', 'Dana Whitfield'),
  found('ORG', 'Acme Logistics'),
  found('ADDRESS', '12 Baker Street, London NW1 6XE'),
  found('ORG', 'Google', { kept: 'public-name' }),
];

function memoryVault(): IssueVault {
  let number = 0;
  return {
    prepare: (items) =>
      Promise.resolve({
        dateOffsetDays: 40,
        values: items.map(() => {
          number += 1;
          return {
            kind: 'new' as const,
            seed: new Uint8Array(32).fill(number),
            number,
          };
        }),
      }),
    commit: (entries) =>
      Promise.resolve({
        values: entries.map((entry): CommittedValue => ({
          kind: 'inserted',
          standIn: entry.standIn,
        })),
        missing: 0,
      }),
  };
}

function pipeline(issued: IssuedValue[] = []) {
  const reports: PipelineReport[] = [];
  const rewrites: { original: string; rewrites: readonly Rewrite[] }[] = [];
  const created = createPipeline({
    detect: () => Promise.resolve(DETECTIONS),
    normalise: (d) => normaliseReal(d.type, d.subtype, d.country, d.value),
    engine: () => Promise.resolve(testEngine()),
    mask: (_items, issue) => issue(memoryVault()),
    isIssued: () => false,
    issued: () => issued,
    entityTypes: () => MASKABLE_TYPES,
    report: (report) => reports.push(report),
    rewritten: (original, list) => rewrites.push({ original, rewrites: list }),
  });
  return { ...created, reports, rewrites };
}

describe('the pipeline with names, organisations and addresses', () => {
  it('masks people, organisations and addresses, keeps public names, and counts them', async () => {
    const { transform, reports } = pipeline();
    const out = await transform(PROMPT);
    for (const real of [
      'Dana Whitfield',
      'Acme Logistics',
      'Baker Street',
      'NW1 6XE',
    ]) {
      expect(out).not.toContain(real);
    }
    // The kept public name and the kept city stay as written.
    expect(out).toContain('Google');
    expect(out).toContain('London');
    expect(reports[0]?.masked).toBe(3);
    expect(reports[0]?.kept).toBe(1);
  });

  it('masks a kept name that was masked earlier in the conversation', async () => {
    const { transform, reports } = pipeline([
      { type: 'ORG', real: 'GOOGLE', standIn: 'Hartwell Systems' },
    ]);
    const out = await transform(PROMPT);
    expect(out).not.toContain('Google');
    expect(reports[0]?.kept).toBe(0);
    expect(reports[0]?.masked).toBe(4);
  });

  it('tells which spans were rewritten, with their replacements', async () => {
    const { transform, rewrites } = pipeline();
    const out = await transform(PROMPT);
    const [call] = rewrites;
    expect(call?.original).toBe(PROMPT);
    expect(call?.rewrites).toHaveLength(3);
    // Applying the rewrites to the prompt gives the masked text.
    let rebuilt = '';
    let cursor = 0;
    for (const rewrite of call?.rewrites ?? []) {
      rebuilt += PROMPT.slice(cursor, rewrite.start) + rewrite.text;
      cursor = rewrite.end;
    }
    expect(rebuilt + PROMPT.slice(cursor)).toBe(out);
  });
});

describe('needsMasking and maskedBefore', () => {
  const kept = found('ORG', 'Google', { kept: 'public-name' });

  it('skips a kept public name unless it was masked before', () => {
    expect(needsMasking(kept, MASKABLE_TYPES, () => false)).toBe(false);
    expect(
      needsMasking(
        kept,
        MASKABLE_TYPES,
        () => false,
        () => true,
      ),
    ).toBe(true);
  });

  it('compares names without case, accents or titles, and by type', () => {
    const person = found('PERSON', 'Dana Whitfield', { kept: 'public-name' });
    expect(
      maskedBefore(person, [
        {
          type: 'PERSON',
          real: 'Ms. Dana Whitfield',
          standIn: 'Olivia Hughes',
        },
      ]),
    ).toBe(true);
    expect(
      maskedBefore(person, [
        { type: 'ORG', real: 'Dana Whitfield', standIn: 'Olivia Hughes' },
      ]),
    ).toBe(false);
  });
});

describe('names in other scripts', () => {
  it('masks Chinese and Arabic names (stand-ins compared in their own script)', async () => {
    for (const [text, name] of [
      ['请把报告发给李国强先生。', '李国强'],
      ['أرسل الرسالة إلى السيد أشرف الخليفي اليوم', 'أشرف الخليفي'],
    ] as const) {
      const start = text.indexOf(name);
      const { transform } = createPipeline({
        detect: () =>
          Promise.resolve([
            {
              type: 'PERSON',
              subtype: null,
              country: null,
              start,
              end: start + name.length,
              value: name,
              confidence: 0.9,
              validated: false,
              source: 'dictionary',
              status: 'confirmed',
              alternatives: [],
            },
          ]),
        normalise: (d) => normaliseReal(d.type, d.subtype, d.country, d.value),
        engine: () => Promise.resolve(testEngine()),
        mask: (_items, issue) => issue(memoryVault()),
        isIssued: () => false,
        issued: () => [],
        entityTypes: () => MASKABLE_TYPES,
      });
      const out = await transform(text);
      expect(out).not.toContain(name);
      expect(out.slice(0, start)).toBe(text.slice(0, start));
    }
  });
});
