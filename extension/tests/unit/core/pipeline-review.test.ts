import { describe, expect, it, vi } from 'vitest';
import { normaliseReal } from '@/src/core/detect/normal-form.ts';
import {
  createPipeline,
  MASKABLE_TYPES,
  type CommittedValue,
  type IssueVault,
  type PipelineReport,
} from '@/src/core/pipeline.ts';
import {
  ReviewCancelled,
  type ReviewAnswer,
  type ReviewChoice,
  type ReviewRequest,
} from '@/src/core/review/types.ts';
import type { Detection, EntityType } from '@/src/shared/entities.ts';
import type { MaskItem } from '@/src/shared/vault-protocol.ts';
import { testEngine } from '../word-lists.ts';

/** Fictional values; a published example number written compact. */
const PROMPT =
  'Mail robin_hale@example.com, call 0612345678, and thank Barack Obama.';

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
    confidence: 0.9,
    validated: true,
    source: 'rule',
    status: 'confirmed',
    alternatives: [],
    ...options,
  };
}

const EMAIL = found('EMAIL', 'robin_hale@example.com');
const POSSIBLE = found('PHONE', '0612345678', {
  status: 'possible',
  country: 'FR',
});
const KEPT = found('PERSON', 'Barack Obama', {
  source: 'ner',
  kept: 'public-name',
});

function memoryVault(stored: string[]): IssueVault {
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
    commit: (entries) => {
      stored.push(...entries.map((entry) => entry.item.value));
      return Promise.resolve({
        values: entries.map((entry): CommittedValue => ({
          kind: 'inserted',
          standIn: entry.standIn,
        })),
        missing: 0,
      });
    },
  };
}

function setUp(
  detections: readonly Detection[],
  answer: (request: ReviewRequest) => ReviewAnswer | null,
  own?: (item: MaskItem) => string | undefined,
) {
  const stored: string[] = [];
  const previewed: string[] = [];
  const reports: PipelineReport[] = [];
  const released = vi.fn<(sent: string, items: readonly MaskItem[]) => void>();
  const requests: ReviewRequest[] = [];
  const pipeline = createPipeline({
    detect: () => Promise.resolve([...detections]),
    normalise: (d) => normaliseReal(d.type, d.subtype, d.country, d.value),
    engine: () =>
      Promise.resolve({
        ...testEngine(),
        normalise: (item: MaskItem, standIn: string) =>
          normaliseReal(item.type, item.subtype, item.country, standIn),
      }),
    mask: (_items, issue) => issue(memoryVault(stored)),
    preview: (_items, issue) => issue(memoryVault(previewed)),
    isIssued: () => false,
    entityTypes: () => MASKABLE_TYPES,
    report: (report) => reports.push(report),
    review: (request) => {
      requests.push(request);
      return Promise.resolve(answer(request));
    },
    released,
    ...(own === undefined ? {} : { ownStandIn: own }),
  });
  return { pipeline, stored, previewed, reports, released, requests };
}

const choices = (
  request: ReviewRequest,
  pick: (value: string) => ReviewChoice | undefined,
): ReviewAnswer => {
  const map = new Map<string, ReviewChoice>();
  for (const item of request.items) {
    const choice = pick(item.item.value);
    if (choice !== undefined) map.set(item.key, choice);
  }
  return { choices: map };
};

describe('the pipeline with the Review panel', () => {
  it('does not ask without possible values, unless the send asks for it', async () => {
    const { pipeline, requests } = setUp([EMAIL], () => ({
      choices: new Map(),
    }));
    const out = await pipeline.transform(PROMPT);
    expect(requests).toHaveLength(0);
    expect(out).not.toContain('robin_hale@example.com');
    await pipeline.transform(PROMPT, { review: true });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.requested).toBe(true);
  });

  it('asks before masking when a possible value is there; masked by default', async () => {
    const { pipeline, requests, previewed, stored } = setUp(
      [EMAIL, POSSIBLE, KEPT],
      () => ({ choices: new Map() }),
    );
    const out = await pipeline.transform(PROMPT);
    const [request] = requests;
    expect(
      request?.items.map((item) => [item.item.value, item.status]),
    ).toEqual([
      ['robin_hale@example.com', 'confirmed'],
      ['0612345678', 'possible'],
      ['Barack Obama', 'kept'],
    ]);
    // The preview stores nothing; every listed value got a stand-in.
    expect(previewed).toHaveLength(3);
    expect(request?.items.every((item) => item.standIn !== '')).toBe(true);
    // Defaults: confirmed and possible masked, the kept name as written.
    expect(out).not.toContain('robin_hale@example.com');
    expect(out).not.toContain('0612345678');
    expect(out).toContain('Barack Obama');
    expect(stored).toEqual(['robin_hale@example.com', '0612345678']);
    // The stand-ins shown are the ones sent.
    for (const item of request?.items.slice(0, 2) ?? []) {
      expect(out).toContain(item.standIn);
    }
    expect(request?.spans.map((span) => span.start)).toEqual([
      EMAIL.start,
      POSSIBLE.start,
      KEPT.start,
    ]);
  });

  it('sends a released value as written and tells who must let it through', async () => {
    const { pipeline, released, stored, reports } = setUp(
      [EMAIL, POSSIBLE],
      (request) =>
        choices(request, (value) =>
          value === 'robin_hale@example.com'
            ? { action: 'release' }
            : undefined,
        ),
    );
    const out = await pipeline.transform(PROMPT);
    expect(out).toContain('robin_hale@example.com');
    expect(out).not.toContain('0612345678');
    expect(stored).toEqual(['0612345678']);
    expect(released).toHaveBeenCalledTimes(1);
    const [sent, items] = released.mock.calls[0] ?? [];
    expect(sent).toBe(out);
    expect(items?.map((item) => item.value)).toEqual([
      'robin_hale@example.com',
    ]);
    expect(reports[0]?.released).toBe(1);
    expect(reports[0]?.reviewed).toBe(true);
  });

  it('masks a kept name the user chose to mask', async () => {
    const { pipeline } = setUp([EMAIL, POSSIBLE, KEPT], (request) =>
      choices(request, (value) =>
        value === 'Barack Obama' ? { action: 'mask' } : undefined,
      ),
    );
    const out = await pipeline.transform(PROMPT);
    expect(out).not.toContain('Barack Obama');
  });

  it('uses the stand-in the user typed for a new value', async () => {
    const { pipeline } = setUp([EMAIL, POSSIBLE], (request) =>
      choices(request, (value) =>
        value === 'robin_hale@example.com'
          ? { action: 'mask', standIn: 'dana.reed@example.net' }
          : undefined,
      ),
    );
    const out = await pipeline.transform(PROMPT);
    expect(out).toContain('dana.reed@example.net');
  });

  it("uses the user's saved stand-in without the panel", async () => {
    const { pipeline } = setUp(
      [EMAIL],
      () => null,
      (item) =>
        item.type === 'EMAIL' ? 'saved.stand-in@example.org' : undefined,
    );
    expect(await pipeline.transform(PROMPT)).toContain(
      'saved.stand-in@example.org',
    );
  });

  it('rejects with ReviewCancelled when the user cancels, storing nothing', async () => {
    const { pipeline, stored } = setUp([EMAIL, POSSIBLE], () => null);
    await expect(pipeline.transform(PROMPT)).rejects.toBeInstanceOf(
      ReviewCancelled,
    );
    expect(stored).toEqual([]);
  });

  it('opens an empty panel when asked and nothing was found', async () => {
    const { pipeline, requests } = setUp([], () => ({ choices: new Map() }));
    expect(await pipeline.transform('Hello there.', { review: true })).toBe(
      'Hello there.',
    );
    expect(requests[0]?.items).toEqual([]);
  });

  it('asks for every send with a masked value in "Review every send" mode', async () => {
    const clean = setUp([], () => ({ choices: new Map() }));
    await clean.pipeline.transform('Nothing here.', { reviewIfMasked: true });
    expect(clean.requests).toHaveLength(0);
    const masked = setUp([EMAIL], () => ({ choices: new Map() }));
    await masked.pipeline.transform(PROMPT, { reviewIfMasked: true });
    expect(masked.requests).toHaveLength(1);
  });
});
