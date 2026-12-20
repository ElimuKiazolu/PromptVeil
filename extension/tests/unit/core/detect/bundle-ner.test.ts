import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  createDetection,
  type DetectionConfig,
  type NerAccess,
} from '@/src/core/detect/bundle.ts';
import type { NerBatch } from '@/src/core/detect/ner/cache.ts';
import type { NerSpan } from '@/src/core/detect/ner/run.ts';
import type { Yielder } from '@/src/core/detect/schedule.ts';
import type { EntityType } from '@/src/shared/entities.ts';

const immediate: Yielder = { now: () => 0, yieldNow: () => Promise.resolve() };

const CONFIG: DetectionConfig = {
  homeRegions: ['GB'],
  preferredRegions: [],
  entityTypes: new Set<EntityType>(['PERSON', 'ORG', 'ADDRESS', 'EMAIL']),
  idPacks: {},
  keepCity: true,
  maskPrivateIps: false,
  nerThreshold: 0.6,
  keepPublicNames: true,
};

/**
 * A fake model that tags fixed names (fictional, and one well-known
 * organisation only to test the public-name rule).
 */
const TAGS: readonly [string, NerSpan['kind']][] = [
  ['Dana Whitfield', 'person'],
  ['Acme Logistics', 'organisation'],
  ['Google', 'organisation'],
  ['London', 'location'],
];

function fakeNer(options: { fail?: () => Error | null } = {}) {
  const batches: string[][] = [];
  let lists = 0;
  const batch: NerBatch = (texts) => {
    batches.push([...texts]);
    const error = options.fail?.() ?? null;
    if (error !== null) return Promise.reject(error);
    return Promise.resolve(
      texts.map((text) =>
        TAGS.flatMap(([name, kind]) => {
          const at = text.indexOf(name);
          return at === -1
            ? []
            : [{ start: at, end: at + name.length, kind, score: 0.97 }];
        }),
      ),
    );
  };
  const access: NerAccess = {
    batch,
    loadCommonWords: () =>
      Promise.resolve({ version: 1, words: { en: ['harvest', 'will'] } }),
    loadOrdinaryWords: () =>
      Promise.resolve({ version: 1, words: { en: ['notes', 'rota'] } }),
    loadPublicNames: () => {
      lists += 1;
      return Promise.resolve({
        version: 1,
        people: [],
        organisations: ['google'],
      });
    },
  };
  return { access, batches, lists: () => lists };
}

/** The shipped word lists, read from disk. */
const diskWords = (name: string): Promise<unknown> =>
  Promise.resolve(
    JSON.parse(
      readFileSync(
        new URL(`../../../../public/data/${name}.json`, import.meta.url),
        'utf8',
      ),
    ),
  );

const summary = (
  found: readonly { type: string; value: string; kept?: string }[],
) => found.map((d) => `${d.type}${d.kept ? ':kept' : ''}:${d.value}`);

describe('detection runtime with NER', () => {
  it('gives the rule findings of a draft without waiting for the model (P8.4)', async () => {
    const ner = fakeNer();
    const stalled: NerAccess = {
      ...ner.access,
      batch: () => new Promise(() => undefined),
    };
    const runtime = createDetection(
      {
        ...CONFIG,
        entityTypes: new Set<EntityType>([...CONFIG.entityTypes, 'PHONE']),
      },
      immediate,
      diskWords,
      stalled,
    );
    const text = 'Dana Whitfield (dana@example.com) on 07400 123456.';
    expect(summary(await runtime.rules(text))).toEqual([
      'EMAIL:dana@example.com',
      'PHONE:07400 123456',
    ]);
    // The full analysis is the one that waits for the model.
    const full = runtime.analyse(text);
    const settled = await Promise.race([
      full.then(() => 'done'),
      new Promise((resolve) =>
        setTimeout(() => {
          resolve('waiting');
        }, 50),
      ),
    ]);
    expect(settled).toBe('waiting');
  });

  it('merges rules, names, organisations and addresses', async () => {
    const ner = fakeNer();
    const runtime = createDetection(CONFIG, immediate, diskWords, ner.access);
    const found = await runtime.analyse(
      'Dana Whitfield of Acme Logistics (dana@example.com) lives at 12 Baker Street, London NW1 6XE.',
    );
    expect(summary(found)).toEqual([
      'PERSON:Dana Whitfield',
      'ORG:Acme Logistics',
      'EMAIL:dana@example.com',
      'ADDRESS:12 Baker Street, London NW1 6XE',
    ]);
  });

  it('keeps well-known names and loads the list once', async () => {
    const ner = fakeNer();
    const runtime = createDetection(CONFIG, immediate, diskWords, ner.access);
    expect(
      summary(await runtime.analyse('Dana Whitfield works at Google.')),
    ).toEqual(['PERSON:Dana Whitfield', 'ORG:kept:Google']);
    await runtime.analyse('Google again.');
    expect(ner.lists()).toBe(1);
    // Switched off: nothing is kept.
    runtime.configure({ ...CONFIG, keepPublicNames: false });
    expect(
      summary(await runtime.analyse('Dana Whitfield works at Google.')),
    ).toEqual(['PERSON:Dana Whitfield', 'ORG:Google']);
  });

  it('masks everything when the public-name list cannot be read, and tries again later', async () => {
    const ner = fakeNer();
    let fail = true;
    const runtime = createDetection(CONFIG, immediate, diskWords, {
      ...ner.access,
      loadPublicNames: () =>
        fail
          ? Promise.reject(new Error('missing'))
          : ner.access.loadPublicNames(),
    });
    expect(summary(await runtime.analyse('At Google.'))).toEqual([
      'ORG:Google',
    ]);
    fail = false;
    expect(summary(await runtime.analyse('At Google today.'))).toEqual([
      'ORG:kept:Google',
    ]);
  });

  it('lets a Send reuse what the typing pre-pass found (only changed sentences go to the model)', async () => {
    const ner = fakeNer();
    const runtime = createDetection(CONFIG, immediate, diskWords, ner.access);
    await runtime.prepare('Hello. Dana Whitfield called.');
    expect(ner.batches).toEqual([['Hello.', 'Dana Whitfield called.']]);
    await runtime.analyse('Hello. Dana Whitfield called. Acme Logistics too.');
    expect(ner.batches[1]).toEqual(['Acme Logistics too.']);
  });

  it('fails the analysis when the model fails (the Send is then blocked)', async () => {
    const ner = fakeNer({ fail: () => new Error('timeout') });
    const runtime = createDetection(CONFIG, immediate, diskWords, ner.access);
    await expect(runtime.analyse('Dana Whitfield called.')).rejects.toThrow(
      'timeout',
    );
    await expect(
      runtime.scan('Dana Whitfield called.', 'write'),
    ).rejects.toThrow('timeout');
  });

  it('skips the model when no type that needs it is on', async () => {
    const ner = fakeNer();
    const runtime = createDetection(
      { ...CONFIG, entityTypes: new Set<EntityType>(['EMAIL']) },
      immediate,
      undefined,
      ner.access,
    );
    await runtime.analyse('Dana Whitfield, dana@example.com');
    expect(ner.batches).toEqual([]);
  });

  it('carries model results over to the rewritten sentences of a masked prompt', async () => {
    const ner = fakeNer();
    const runtime = createDetection(CONFIG, immediate, diskWords, ner.access);
    const prompt = 'Dana Whitfield called. Acme Logistics wrote to her.';
    await runtime.analyse(prompt);
    const start = prompt.indexOf('Dana Whitfield');
    runtime.rememberRewrite(prompt, [
      { start, end: start + 'Dana Whitfield'.length, text: 'Olivia Hughes' },
    ]);
    // The rewritten prompt (as the message check sees it) needs no model run.
    const masked = 'Olivia Hughes called. Acme Logistics wrote to her.';
    const found = await runtime.scan(masked, 'write');
    expect(ner.batches).toHaveLength(1);
    expect(summary(found)).toEqual(['ORG:Acme Logistics']);
  });

  it('forgets model results on clear', async () => {
    const ner = fakeNer();
    const runtime = createDetection(CONFIG, immediate, diskWords, ner.access);
    await runtime.analyse('Dana Whitfield called.');
    runtime.clear();
    await runtime.analyse('Dana Whitfield called.');
    expect(ner.batches).toHaveLength(2);
  });
});

describe('carry-over and dictionary names (P7.4)', () => {
  const held = (type: EntityType, real: string) => ({
    type,
    subtype: null,
    country: null,
    real,
  });

  it('adds values masked in an earlier chat that the model misses', async () => {
    const ner = fakeNer();
    const runtime = createDetection(CONFIG, immediate, diskWords, ner.access);
    const text = 'Follow up with Corvane Logistics about the invoice.';
    const found = await runtime.carried(
      text,
      [held('ORG', 'Corvane Logistics')],
      await runtime.analyse(text),
    );
    expect(summary(found)).toContain('ORG:Corvane Logistics');
  });

  it('leaves public names to each chat and guards single common words', async () => {
    const ner = fakeNer();
    const runtime = createDetection(CONFIG, immediate, diskWords, ner.access);
    const text = 'Google said the harvest was late; Harvest replied.';
    const found = await runtime.carried(
      text,
      [held('ORG', 'Google'), held('ORG', 'Harvest')],
      [],
    );
    expect(found).toEqual([]);
    expect(
      await runtime.publicValues([
        held('ORG', 'Google'),
        held('ORG', 'Harvest'),
      ]),
    ).toEqual([true, false]);
  });

  it('finds a Chinese name the model does not', async () => {
    const ner = fakeNer();
    const runtime = createDetection(CONFIG, immediate, diskWords, ner.access);
    const found = await runtime.analyse('请把报告发给李国强先生。');
    expect(summary(found)).toEqual(['PERSON:李国强']);
    expect(found[0]?.source).toBe('dictionary');
  });

  it('blocks the analysis when a name list cannot load', async () => {
    const ner = fakeNer();
    const runtime = createDetection(
      CONFIG,
      immediate,
      () => Promise.reject(new Error('gone')),
      ner.access,
    );
    await expect(runtime.analyse('请把报告发给李国强先生。')).rejects.toThrow();
  });
});
