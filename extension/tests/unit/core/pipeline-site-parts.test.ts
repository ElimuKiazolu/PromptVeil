import { describe, expect, it } from 'vitest';
import {
  heldNameParts,
  nameWordCandidates,
} from '@/src/core/detect/names/site-parts.ts';
import { createPipeline, type PipelineReport } from '@/src/core/pipeline.ts';
import type { MaskItem } from '@/src/shared/vault-protocol.ts';

// Fictional names; "Will" and "Rose" are ordinary words too.
const NAMES = new Set(['priya', 'venkataraman', 'will', 'rose', 'hunt']);
const ORDINARY = new Set(['will', 'rose', 'hunt', 'what', 'remember']);
const tests = {
  isName: (word: string) => NAMES.has(word),
  isOrdinary: (word: string) => ORDINARY.has(word),
};

describe('single name-part candidates (P8.4 guards)', () => {
  it('are capitalised name-index words that are not ordinary words, outside detections', () => {
    const text =
      'What do you remember about Priya? Will said Rose and priya and PRIYA.';
    expect(nameWordCandidates(text, [], tests)).toEqual([
      { start: 27, end: 32, value: 'Priya' },
    ]);
    // Inside a detection already made: not a candidate.
    expect(nameWordCandidates(text, [{ start: 27, end: 32 }], tests)).toEqual(
      [],
    );
    // Glued to letters, digits or an apostrophe-joined word: not a word.
    expect(nameWordCandidates("Priya2 O'Priya", [], tests)).toEqual([]);
  });

  it('take an ordinary-word name only with a person cue right next to it', () => {
    const values = (text: string) =>
      nameWordCandidates(text, [], tests).map((c) => c.value);
    expect(values('Ask Rose and tell Will.')).toEqual(['Rose', 'Will']);
    expect(values("Rose's notes")).toEqual(['Rose']);
    expect(values('Rose early, Will said.')).toEqual([]);
  });

  it('take an ordinary-word part of a person masked in the chat shown now', () => {
    const held = heldNameParts([
      { type: 'PERSON', real: 'Rose Hunt-Venkataraman' },
      { type: 'PERSON', real: 'Will' },
      { type: 'ORG', real: 'Will Logistics' },
    ]);
    expect(held).toEqual(['rose', 'hunt', 'venkataraman']);
    const here = {
      ...tests,
      isHeldHere: (word: string) => held.includes(word),
    };
    expect(
      nameWordCandidates('Rose said Will would come.', [], here).map(
        (c) => c.value,
      ),
    ).toEqual(['Rose']);
  });
});

describe('the pipeline with site name parts', () => {
  const run = async (known: boolean) => {
    const asked: MaskItem[][] = [];
    const reports: PipelineReport[] = [];
    const masked: MaskItem[][] = [];
    const { transform } = createPipeline({
      detect: () => Promise.resolve([]),
      normalise: (detection) => detection.value.toLowerCase(),
      engine: () =>
        Promise.resolve({
          load: () => Promise.resolve(),
          standIn: () => null,
        }),
      siteNames: {
        candidates: (text) =>
          Promise.resolve(nameWordCandidates(text, [], tests)),
        known: (items) => {
          asked.push([...items]);
          return Promise.resolve(items.map(() => known));
        },
      },
      mask: (items) => {
        masked.push([...items]);
        return Promise.resolve(
          items.map(() => ({ value: 'Aliza', variants: [] })),
        );
      },
      isIssued: () => false,
      entityTypes: () => new Set(['PERSON']),
      report: (report) => {
        reports.push(report);
      },
    });
    const out = await transform('What do you remember about Priya?');
    return { out, asked, reports, masked };
  };

  it("masks a part the site knows as one person's", async () => {
    const { out, asked, reports, masked } = await run(true);
    expect(asked[0]?.map((item) => item.normalised)).toEqual(['priya']);
    expect(masked[0]?.map((item) => item.value)).toEqual(['Priya']);
    expect(out).toBe('What do you remember about Aliza?');
    expect(reports[0]).toMatchObject({ siteParts: 1, partsSkipped: 0 });
  });

  it('leaves an unknown part as written and counts it', async () => {
    const { out, masked, reports } = await run(false);
    expect(out).toBe('What do you remember about Priya?');
    expect(masked).toEqual([]);
    expect(reports[0]).toMatchObject({ partsSkipped: 1 });
  });
});
