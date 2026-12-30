import { describe, expect, it, vi } from 'vitest';
import {
  createDetection,
  withoutStandIns,
  type DetectionConfig,
} from '@/src/core/detect/bundle.ts';
import type { Yielder } from '@/src/core/detect/schedule.ts';
import type { Concept } from '@/src/core/concepts/types.ts';

const immediate: Yielder = { now: () => 0, yieldNow: () => Promise.resolve() };

const CONFIG: DetectionConfig = {
  homeRegions: [],
  preferredRegions: [],
  entityTypes: new Set(['EMAIL']),
  idPacks: {},
  keepCity: true,
  maskPrivateIps: false,
  nerThreshold: 0.6,
  keepPublicNames: true,
};

/** A fictional topic. */
const HEALTH: Concept = {
  id: 'c-health',
  label: 'health',
  description: 'My own health.',
  keywords: ['biopsy'],
  examples: [],
  action: 'mask',
  standIn: '[a private health matter]',
  profile: null,
  createdAt: 1,
};

function runtimeWith(
  embed: (texts: readonly string[]) => Promise<Float32Array[]>,
) {
  return createDetection(CONFIG, immediate, undefined, {
    batch: (texts) => Promise.resolve(texts.map(() => [])),
    loadPublicNames: () => Promise.resolve([]),
    loadCommonWords: () => Promise.resolve({}),
    loadOrdinaryWords: () => Promise.resolve({}),
    embed,
  });
}

/** Every text embedded to the same direction (nothing is close by meaning). */
const flat = (texts: readonly string[]) =>
  Promise.resolve(
    texts.map((_, i) => {
      const v = new Float32Array(384);
      v[i % 384] = 1;
      return v;
    }),
  );

describe('private topics in the detection module (FB-1.4)', () => {
  it('blanks stand-ins and keeps offsets', () => {
    expect(withoutStandIns('[a] and [a] stay', ['[a]'])).toBe(
      '    and     stay',
    );
    expect(withoutStandIns('nothing', ['', 'x y'])).toBe('nothing');
  });

  it('embeds nothing without topics', async () => {
    const embed = vi.fn(flat);
    const found = await runtimeWith(embed).concepts(
      'My biopsy is on Monday.',
      [],
      0.25,
    );
    expect(found).toEqual({ detections: [], blocked: [] });
    expect(embed).not.toHaveBeenCalled();
  });

  it('finds a sentence by keyword and gives it the topic stand-in', async () => {
    const runtime = runtimeWith(vi.fn(flat));
    const text = 'Book the room. My biopsy is on Monday.';
    const found = await runtime.concepts(text, [HEALTH], 0.99);
    expect(found.detections.map((d) => [d.value, d.status, d.concept])).toEqual(
      [['My biopsy is on Monday.', 'confirmed', 'c-health']],
    );
    const standIn = runtime.standIn(
      {
        type: 'CONCEPT',
        subtype: null,
        country: null,
        value: 'My biopsy is on Monday.',
        normalised: 'My biopsy is on Monday.',
        number: 1,
        dateOffsetDays: 0,
        now: 0,
      },
      new Uint8Array(32),
      0,
    );
    expect(standIn?.value).toBe('[a private health matter]');
  });

  it('leaves the chat’s stand-ins out of matching', async () => {
    const runtime = runtimeWith(vi.fn(flat));
    const found = await runtime.concepts(
      '[a private health matter] about the biopsy topic is done.',
      [{ ...HEALTH, keywords: ['private'] }],
      0.99,
      ['[a private health matter]'],
    );
    expect(found.detections).toEqual([]);
  });

  it('reports sentences about a blocked topic with their normal form', async () => {
    const found = await runtimeWith(vi.fn(flat)).concepts(
      'My  biopsy is on Monday.',
      [{ ...HEALTH, action: 'block' }],
      0.99,
    );
    expect(found.detections).toEqual([]);
    expect(found.blocked.map((hit) => hit.normalised)).toEqual([
      'My biopsy is on Monday.',
    ]);
  });

  it('rejects when embeddings cannot be had (fail closed)', async () => {
    const runtime = runtimeWith(() => Promise.reject(new Error('down')));
    await expect(
      runtime.concepts('My doctor called again today.', [HEALTH], 0.25),
    ).rejects.toThrow('down');
  });

  it('matches a sentence holding a stand-in by keywords only', async () => {
    // Everything is "close" by meaning here.
    const near = (texts: readonly string[]) =>
      Promise.resolve(
        texts.map(() => {
          const v = new Float32Array(384);
          v[0] = 1;
          return v;
        }),
      );
    const embed = vi.fn(near);
    const topic = { ...HEALTH, keywords: [], examples: ['My doctor called.'] };
    const found = await runtimeWith(embed).concepts(
      'Ask Dana Whitfield about the clinic visit. Then book the doctor visit.',
      [topic],
      0.25,
      ['Dana Whitfield'],
    );
    expect(found.detections.map((d) => d.value)).toEqual([
      'Then book the doctor visit.',
    ]);
    expect(embed.mock.calls.flat(2)).not.toContain(
      'Ask                about the clinic visit.',
    );
  });

  it('matches by keywords only when asked (a prompt judged at its send)', async () => {
    const near = (texts: readonly string[]) =>
      Promise.resolve(
        texts.map(() => {
          const v = new Float32Array(384);
          v[0] = 1;
          return v;
        }),
      );
    const embed = vi.fn(near);
    const runtime = runtimeWith(embed);
    const topic = { ...HEALTH, examples: ['My doctor called.'] };
    const found = await runtime.concepts(
      'Book the doctor visit for Friday. My biopsy is on Monday.',
      [topic],
      0.25,
      [],
      false,
    );
    expect(found.detections.map((d) => d.value)).toEqual([
      'My biopsy is on Monday.',
    ]);
    // Only the topic's own anchor texts were embedded, no sentence.
    expect(embed.mock.calls.flat(2)).not.toContain(
      'Book the doctor visit for Friday.',
    );
  });
});
