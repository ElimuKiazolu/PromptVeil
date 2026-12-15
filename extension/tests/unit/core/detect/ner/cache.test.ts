import { describe, expect, it } from 'vitest';
import {
  createNerCache,
  NerClearedError,
  NerSupersededError,
  type NerBatch,
} from '@/src/core/detect/ner/cache.ts';
import type { NerSpan } from '@/src/core/detect/ner/run.ts';
import { nerUnits } from '@/src/core/detect/ner/units.ts';

/** Fictional names only. */
const NAMES = ['Dana Whitfield', 'Ola Brennan', 'Acme Logistics'];

/** A fake model: every listed name in a text is a person (score 0.9). */
function fakeModel() {
  const batches: string[][] = [];
  const gates: (() => void)[] = [];
  let hold = false;
  let fail: Error | null = null;
  const batch: NerBatch = async (texts) => {
    batches.push([...texts]);
    if (hold) await new Promise<void>((resolve) => gates.push(resolve));
    if (fail !== null) throw fail;
    return texts.map((text) => {
      const spans: NerSpan[] = [];
      for (const name of NAMES) {
        const at = text.indexOf(name);
        if (at !== -1) {
          spans.push({
            start: at,
            end: at + name.length,
            kind: 'person',
            score: 0.9,
          });
        }
      }
      return spans;
    });
  };
  return {
    batch,
    batches,
    holdBatches: (on: boolean) => {
      hold = on;
    },
    release: () => {
      for (const gate of gates.splice(0)) gate();
    },
    failWith: (error: Error | null) => {
      fail = error;
    },
  };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

describe('nerUnits', () => {
  it('cuts sentences and lines, trims them and skips units without letters', () => {
    const text =
      '  Dana Whitfield called.  Then 42.\nOla Brennan wrote!\n\n123 456\n';
    expect(nerUnits(text).map((unit) => unit.text)).toEqual([
      'Dana Whitfield called.',
      'Then 42.',
      'Ola Brennan wrote!',
    ]);
    for (const unit of nerUnits(text)) {
      expect(text.slice(unit.start, unit.end)).toBe(unit.text);
    }
  });

  it('keeps abbreviations inside a sentence', () => {
    expect(
      nerUnits('Dr. Dana Whitfield is here. Yes.').map((u) => u.text),
    ).toEqual(['Dr. Dana Whitfield is here.', 'Yes.']);
  });
});

describe('createNerCache', () => {
  it('returns spans at their offsets in the whole text and asks the model once per sentence', async () => {
    const model = fakeModel();
    const cache = createNerCache(model.batch);
    const text = 'Hello there. I met Dana Whitfield today.';
    const spans = await cache.spans(text, 'send');
    expect(spans.map((span) => text.slice(span.start, span.end))).toEqual([
      'Dana Whitfield',
    ]);
    expect(model.batches).toEqual([
      ['Hello there.', 'I met Dana Whitfield today.'],
    ]);
    // An edit to one sentence sends only that sentence.
    await cache.spans('Hello there. I met Ola Brennan today.', 'send');
    expect(model.batches[1]).toEqual(['I met Ola Brennan today.']);
    // Text seen before needs no model run at all.
    await cache.spans(text, 'send');
    expect(model.batches).toHaveLength(2);
  });

  it('runs one batch at a time and sends what was asked meanwhile together', async () => {
    const model = fakeModel();
    model.holdBatches(true);
    const cache = createNerCache(model.batch);
    const first = cache.spans('Dana Whitfield wrote.', 'send');
    await flush();
    const second = cache.spans('Ola Brennan wrote.', 'send');
    const third = cache.spans('Acme Logistics wrote.', 'send');
    await flush();
    expect(model.batches).toEqual([['Dana Whitfield wrote.']]);
    model.release();
    await first;
    await flush();
    expect(model.batches[1]).toEqual([
      'Ola Brennan wrote.',
      'Acme Logistics wrote.',
    ]);
    model.release();
    await Promise.all([second, third]);
  });

  it('lets a Send join a sentence already in a batch instead of sending it again', async () => {
    const model = fakeModel();
    model.holdBatches(true);
    const cache = createNerCache(model.batch);
    const prepass = cache.spans('Dana Whitfield wrote.', 'draft');
    await flush();
    const send = cache.spans('Dana Whitfield wrote.', 'send');
    model.release();
    expect(await send).toEqual(await prepass);
    expect(model.batches).toHaveLength(1);
  });

  it('drops an older draft’s queued sentences for a newer draft, but never ones a Send needs', async () => {
    const model = fakeModel();
    model.holdBatches(true);
    const cache = createNerCache(model.batch);
    const running = cache.spans('First sentence here.', 'draft');
    await flush();
    const old = cache.spans('Dana Whitfield wrote.', 'draft');
    const needed = cache.spans('Ola Brennan wrote.', 'send');
    const newer = cache.spans('Acme Logistics wrote.', 'draft');
    await expect(old).rejects.toBeInstanceOf(NerSupersededError);
    model.release();
    await running;
    await flush();
    model.release();
    await Promise.all([needed, newer]);
    expect(model.batches[1]).toEqual([
      'Ola Brennan wrote.',
      'Acme Logistics wrote.',
    ]);
  });

  it('keeps queued sentences once a Send joins their pre-pass (need)', async () => {
    const model = fakeModel();
    model.holdBatches(true);
    const cache = createNerCache(model.batch);
    const running = cache.spans('First sentence here.', 'draft');
    await flush();
    const draft = cache.spans('Dana Whitfield wrote.', 'draft');
    cache.need('Dana Whitfield wrote.');
    const other = cache.spans('Something else entirely.', 'draft');
    model.release();
    await running;
    await flush();
    model.release();
    await expect(draft).resolves.toHaveLength(1);
    await other;
  });

  it('fails every caller of a failed batch, caches nothing, and tries again next time', async () => {
    const model = fakeModel();
    const cache = createNerCache(model.batch);
    model.failWith(new Error('timeout'));
    await expect(cache.spans('Dana Whitfield wrote.', 'send')).rejects.toThrow(
      'timeout',
    );
    expect(cache.cached('Dana Whitfield wrote.')).toBeUndefined();
    model.failWith(null);
    await expect(
      cache.spans('Dana Whitfield wrote.', 'send'),
    ).resolves.toHaveLength(1);
    expect(model.batches).toHaveLength(2);
  });

  it('rejects a batch result of the wrong length', async () => {
    const cache = createNerCache(() => Promise.resolve([]));
    await expect(
      cache.spans('Dana Whitfield wrote.', 'send'),
    ).rejects.toBeInstanceOf(RangeError);
  });

  it('sends a Send or message check before other writes, and those before the pre-pass', async () => {
    const model = fakeModel();
    model.holdBatches(true);
    // One unit per batch, so the order of batches is the queue's order.
    const cache = createNerCache(model.batch, { maxBatchChars: 1 });
    const running = cache.spans('First sentence here.', 'write');
    await flush();
    const draft = cache.spans('Imogen Thackeray wrote.', 'draft');
    const write = cache.spans('Acme Logistics wrote.', 'write');
    const send = cache.spans('Dana Whitfield wrote.', 'send');
    model.holdBatches(false);
    model.release();
    await Promise.all([running, draft, write, send]);
    expect(model.batches).toEqual([
      ['First sentence here.'],
      ['Dana Whitfield wrote.'],
      ['Acme Logistics wrote.'],
      ['Imogen Thackeray wrote.'],
    ]);
  });

  it('moves a queued unit up when it is asked for at a higher priority', async () => {
    const model = fakeModel();
    model.holdBatches(true);
    const cache = createNerCache(model.batch, { maxBatchChars: 1 });
    const running = cache.spans('First sentence here.', 'write');
    await flush();
    const telemetry = cache.spans('Acme Logistics wrote.', 'write');
    const title = cache.spans('Ola Brennan wrote.', 'write');
    // A message check needs the second write's unit: it goes first now.
    const message = cache.spans('Ola Brennan wrote.', 'send');
    model.holdBatches(false);
    model.release();
    await Promise.all([running, telemetry, title, message]);
    expect(model.batches.slice(1)).toEqual([
      ['Ola Brennan wrote.'],
      ['Acme Logistics wrote.'],
    ]);
  });

  it('forgets results on clear, drops queued pre-pass sentences, and keeps nothing asked before it', async () => {
    const model = fakeModel();
    model.holdBatches(true);
    const cache = createNerCache(model.batch);
    const running = cache.spans('Dana Whitfield wrote.', 'send');
    await flush();
    const needed = cache.spans('Ola Brennan wrote.', 'send');
    const draft = cache.spans('Imogen Thackeray wrote.', 'draft');
    cache.clear();
    await expect(draft).rejects.toBeInstanceOf(NerClearedError);
    model.holdBatches(false);
    model.release();
    // A send or check waiting still gets its answer (a clear during it,
    // e.g. a conversation change, must not block it), but nothing asked
    // before the clear is kept.
    await expect(running).resolves.toHaveLength(1);
    await expect(needed).resolves.toHaveLength(1);
    expect(cache.cached('Dana Whitfield wrote.')).toBeUndefined();
    expect(cache.cached('Ola Brennan wrote.')).toBeUndefined();
  });

  it('splits batches at the character limit and keeps at most `size` sentences', async () => {
    const model = fakeModel();
    const cache = createNerCache(model.batch, { size: 2, maxBatchChars: 30 });
    await cache.spans(
      'Dana Whitfield wrote one.\nOla Brennan wrote two.\nAcme Logistics wrote.',
      'send',
    );
    expect(model.batches.map((batch) => batch.length)).toEqual([1, 1, 1]);
    expect(cache.cached('Dana Whitfield wrote one.')).toBeUndefined();
    expect(cache.cached('Acme Logistics wrote.')).toBeDefined();
  });

  it('remembers results found another way', async () => {
    const model = fakeModel();
    const cache = createNerCache(model.batch);
    cache.remember('Olivia Hughes wrote.', []);
    await expect(cache.spans('Olivia Hughes wrote.', 'send')).resolves.toEqual(
      [],
    );
    expect(model.batches).toHaveLength(0);
  });
});
