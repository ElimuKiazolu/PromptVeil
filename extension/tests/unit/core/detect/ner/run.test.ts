import { describe, expect, it } from 'vitest';
import { NerAlignmentError } from '@/src/core/detect/ner/align.ts';
import type { TokenPrediction } from '@/src/core/detect/ner/decode.ts';
import { parseLabels } from '@/src/core/detect/ner/labels.ts';
import {
  NER_MAX_CHARS,
  NerTooLongError,
  runNer,
  type NerModel,
} from '@/src/core/detect/ner/run.ts';
import { characterVocab, LABELS, tokenize } from './wordpiece.ts';

const NAMES = new Set(['Dana', 'Whit', '##field', 'Li']);
const VOCAB = characterVocab([...NAMES, 'met', 'in', 'York', 'and']);
const B_PER = LABELS.indexOf('B-PER');
const I_PER = LABELS.indexOf('I-PER');
const B_LOC = LABELS.indexOf('B-LOC');

/**
 * A fake model that tags name pieces as people (B- at a name start, I- inside
 * a name run) and "York" as a place. It records what each window received.
 */
function fakeModel(windowsSeen: string[][] = []): NerModel {
  return {
    labels: parseLabels(LABELS),
    tokenize: (text) => tokenize(VOCAB, text),
    classify: (pieces) => {
      windowsSeen.push([...pieces]);
      const out: TokenPrediction[] = [];
      let inName = false;
      for (const piece of pieces) {
        if (NAMES.has(piece)) {
          out.push({ label: inName ? I_PER : B_PER, score: 0.95 });
          inName = true;
        } else if (piece === 'York') {
          out.push({ label: B_LOC, score: 0.8 });
          inName = false;
        } else {
          out.push({ label: 0, score: 0.99 });
          inName = false;
        }
      }
      return Promise.resolve(out);
    },
  };
}

describe('runNer', () => {
  it('returns spans in the original text', async () => {
    const text = 'Dana Whitfield met Li in York.';
    const result = await runNer(text, fakeModel());
    expect(
      result.spans.map((s) => [s.kind, text.slice(s.start, s.end)]),
    ).toEqual([
      ['person', 'Dana Whitfield'],
      ['person', 'Li'],
      ['location', 'York'],
    ]);
    expect(result.windows).toBe(1);
  });

  it('finds every entity exactly once across many windows', async () => {
    const sentence = 'Dana Whitfield met Li in York.';
    const text = Array.from({ length: 40 }, () => sentence).join(' ');
    const seen: string[][] = [];
    const result = await runNer(text, fakeModel(seen), {
      windows: { maxCoreTokens: 20, contextTokens: 5 },
    });
    expect(result.windows).toBeGreaterThan(10);
    expect(seen).toHaveLength(result.windows);
    expect(result.spans.filter((s) => s.kind === 'person')).toHaveLength(80);
    expect(result.spans.filter((s) => s.kind === 'location')).toHaveLength(40);
    for (const span of result.spans) {
      expect(['Dana Whitfield', 'Li', 'York']).toContain(
        text.slice(span.start, span.end),
      );
    }
  });

  it('reports progress per window', async () => {
    const text = Array.from({ length: 10 }, () => 'Dana met Li.').join(' ');
    const progress: [number, number][] = [];
    await runNer(text, fakeModel(), {
      windows: { maxCoreTokens: 8, contextTokens: 2 },
      onWindow: (done, total) => progress.push([done, total]),
    });
    expect(progress.length).toBeGreaterThan(1);
    expect(progress.at(-1)?.[0]).toBe(progress.at(-1)?.[1]);
  });

  it('returns nothing for text without tokens', async () => {
    expect(await runNer('  \n ', fakeModel())).toEqual({
      spans: [],
      windows: 0,
      tokens: 0,
    });
  });

  it('fails closed: too long, misaligned tokens, a failing model', async () => {
    await expect(
      runNer('a'.repeat(NER_MAX_CHARS + 1), fakeModel()),
    ).rejects.toThrow(NerTooLongError);
    const wrong: NerModel = { ...fakeModel(), tokenize: () => ['Paris'] };
    await expect(runNer('Dana', wrong)).rejects.toThrow(NerAlignmentError);
    const crash: NerModel = {
      ...fakeModel(),
      classify: () => Promise.reject(new Error('worker crashed')),
    };
    await expect(runNer('Dana', crash)).rejects.toThrow('worker crashed');
  });
});
