/**
 * The onboarding's test prompt: every value it shows as a stand-in is
 * replaced by the send pipeline (real rule detector and stand-in engine;
 * the model's names stand in for the on-device model, whose reading the
 * browser checks cover on the copies of all three sites), and nothing in
 * it is a value the detector skips on purpose (fiction ranges, published
 * test values).
 */
import { describe, expect, it } from 'vitest';
import { normaliseReal } from '@/src/core/detect/normal-form.ts';
import { detectRules } from '@/src/core/detect/rules/detector.ts';
import { COUNTRY_PACKS } from '@/src/core/detect/rules/packs/index.ts';
import {
  createPipeline,
  MASKABLE_TYPES,
  needsMasking,
  type CommittedValue,
  type IssueVault,
  type PipelineReport,
} from '@/src/core/pipeline.ts';
import type { CountryCode } from '@/src/shared/country.ts';
import type { Detection } from '@/src/shared/entities.ts';
import { DEMO_PIECES, TEST_PROMPT } from '@/src/ui/pages/demo.ts';
import { testEngine } from '../word-lists.ts';

const compact = (value: string) => value.replace(/[^a-z0-9]/giu, '');
const shown = DEMO_PIECES.filter((piece) => piece.real !== undefined);

function memoryVault(): { vault: IssueVault; used: Set<string> } {
  const used = new Set<string>();
  let number = 0;
  return {
    used,
    vault: {
      prepare: (items) =>
        Promise.resolve({
          dateOffsetDays: 30,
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
          values: entries.map((entry): CommittedValue => {
            used.add(entry.standIn);
            return { kind: 'inserted', standIn: entry.standIn };
          }),
          missing: 0,
        }),
    },
  };
}

/** The model's reading of the names: one PERSON, one ORG. */
function modelFound(text: string): Detection[] {
  return shown
    .filter((piece) => piece.by === 'model')
    .map((piece) => {
      const value = piece.real ?? '';
      const start = text.indexOf(value);
      return {
        type: value === 'Corvane Logistics' ? 'ORG' : 'PERSON',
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
      } satisfies Detection;
    })
    .filter((found) => found.start !== -1);
}

const rulesIn = (text: string, homeRegions: readonly CountryCode[]) =>
  detectRules(text, {
    homeRegions,
    entityTypes: MASKABLE_TYPES,
    packs: COUNTRY_PACKS,
    exclude: [],
  });

// Home regions a first user may pick: the demo must work for each.
const REGIONS: readonly (readonly CountryCode[])[] = [
  ['GB'],
  ['US'],
  ['IN'],
  ['DE', 'FR'],
];

describe('the onboarding demo prompt', () => {
  it('is the pieces with their real values', () => {
    expect(TEST_PROMPT).toBe(
      'Please draft a short note to Priya Venkataraman (priya.v@example.com) confirming that card 4111 1111 1111 1111 paid for our meeting room on Friday at Corvane Logistics.',
    );
    for (const piece of shown) {
      expect(TEST_PROMPT).toContain(piece.real);
      expect(piece.by).toBeDefined();
    }
  });

  it('has its rule values found as confirmed, in every home region', async () => {
    for (const regions of REGIONS) {
      const found = await rulesIn(TEST_PROMPT, regions);
      for (const piece of shown.filter((p) => p.by === 'rules')) {
        const match = found.find((d) => d.value === piece.real);
        expect(
          match,
          `${piece.real ?? ''} in ${regions.join(',')}`,
        ).toMatchObject({ status: 'confirmed' });
      }
    }
  });

  it('sends every highlighted value as a stand-in, in every home region', async () => {
    for (const regions of REGIONS) {
      const { vault, used } = memoryVault();
      const reports: PipelineReport[] = [];
      const { transform } = createPipeline({
        detect: async (text) =>
          [...(await rulesIn(text, regions)), ...modelFound(text)].sort(
            (a, b) => a.start - b.start,
          ),
        normalise: (d) => normaliseReal(d.type, d.subtype, d.country, d.value),
        engine: () => Promise.resolve(testEngine()),
        mask: (_items, issue) => issue(vault),
        isIssued: (value) => used.has(value),
        entityTypes: () => MASKABLE_TYPES,
        report: (report) => reports.push(report),
      });
      const masked = await transform(TEST_PROMPT);
      for (const piece of shown) {
        expect(compact(masked)).not.toContain(compact(piece.real ?? ''));
      }
      expect(reports[0]?.masked).toBe(shown.length);
      // The text around the values is what the onboarding shows.
      for (const piece of DEMO_PIECES.filter((p) => p.real === undefined)) {
        expect(masked).toContain(piece.text);
      }
      // Nothing in the result needs masking again.
      const left = (await rulesIn(masked, regions)).filter((d) =>
        needsMasking(d, MASKABLE_TYPES, (value) => used.has(value)),
      );
      expect(left).toEqual([]);
    }
  });

  it('shows example stand-ins of the same kind, none of them a real value', async () => {
    const example = DEMO_PIECES.map((piece) => piece.text).join('');
    const found = await rulesIn(example, ['GB']);
    // The example card is a published test card: never reported.
    expect(found.some((d) => d.type === 'CARD')).toBe(false);
    expect(found.find((d) => d.type === 'EMAIL')?.value).toBe(
      'dana.w@example.net',
    );
  });
});
