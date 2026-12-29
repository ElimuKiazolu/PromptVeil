/**
 * NER test page (development builds only: `npm run build:devlogs`, the dev
 * server, the browser checks). Sends text through the
 * production path (service worker → offscreen document → worker) and shows
 * what the model found: kind, score, the span's offsets and its text, plus
 * windows, tokens and timings. A benchmark button runs the fixed 50/150/300
 * word inputs (one warm-up, then 20 runs each) and shows p50/p95.
 *
 * Text and results stay in this page; nothing is stored or logged.
 */
import '@/src/ui/theme.css';
import {
  BENCH_WORD_TARGETS,
  benchTexts,
  wordCount,
} from '@/src/dev/bench/texts.ts';
import { summarise, type TimingSummary } from '@/src/dev/bench/stats.ts';
import { entityTypeOf, nerStatus } from '@/src/core/detect/ner/labels.ts';
import { createMessenger, PROTOCOL } from '@/src/shared/messaging.ts';
import type { NerDetected } from '@/src/shared/ner-protocol.ts';

const WARM_RUNS = 20;
/** Generous: the first request creates the document and loads the model. */
const REQUEST_TIMEOUT_MS = 180_000;

const SAMPLE =
  'Dear Dr Ananya Venkataraman, thank you for meeting Thabo Nkosi and Li Wenhao at Pemberton Analytics in London. ' +
  'Lena Hartmann from the Berlin branch of Hartmann Bau will send the contract to Harriet Pemberton next week.';

const messenger = createMessenger(PROTOCOL, browser.runtime);

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

async function detect(text: string): Promise<NerDetected> {
  const result = await messenger.send(
    'ner.detect',
    { texts: [text] },
    { timeoutMs: REQUEST_TIMEOUT_MS },
  );
  if (!result.ok) throw new Error(`messaging: ${result.error}`);
  if (result.value.status === 'error')
    throw new Error(`NER: ${result.value.code}`);
  return result.value;
}

function renderSpans(text: string, detected: NerDetected): HTMLElement {
  const table = el('table', 'mt-3 w-full text-left text-sm tabular-nums');
  const head = el('tr', '');
  for (const label of [
    'Kind',
    'Masked as',
    'Score',
    'Status',
    'Span',
    'Text',
  ]) {
    head.append(el('th', 'pr-3 font-medium', label));
  }
  table.append(head);
  for (const span of detected.results[0]?.spans ?? []) {
    const row = el('tr', '');
    row.append(
      el('td', 'pr-3', span.kind),
      el('td', 'pr-3', entityTypeOf(span.kind) ?? 'hint only'),
      el('td', 'pr-3', span.score.toFixed(3)),
      el(
        'td',
        'pr-3',
        nerStatus(span.score, text.slice(span.start, span.end)) ?? 'dropped',
      ),
      el('td', 'pr-3', `${span.start.toString()}–${span.end.toString()}`),
      el('td', '', text.slice(span.start, span.end)),
    );
    table.append(row);
  }
  return table;
}

function renderSummary(label: string, summary: TimingSummary): HTMLElement {
  return el(
    'p',
    'text-sm tabular-nums',
    `${label}: p50 ${summary.p50.toFixed(0)} ms · p95 ${summary.p95.toFixed(0)} ms · min ${summary.min.toFixed(0)} · max ${summary.max.toFixed(0)} (${summary.runs.toString()} runs)`,
  );
}

function main(): void {
  const app = document.getElementById('app');
  if (!app) return;
  app.append(
    el('h1', 'text-xl font-medium text-spruce', 'PromptVeil NER test'),
    el(
      'p',
      'mt-1 text-sm',
      'Development build only. Runs the production NER path: service worker → offscreen document → model worker. Use fictional text.',
    ),
  );
  const input = el(
    'textarea',
    'mt-4 h-40 w-full rounded-md border border-spruce p-2',
  );
  input.value = SAMPLE;
  input.setAttribute('aria-label', 'Text to check');
  const status = el('p', 'mt-3 text-sm tabular-nums', 'Ready.');
  const output = el('div', '');
  const buttons = el('div', 'mt-3 flex flex-wrap gap-2');
  const detectButton = el(
    'button',
    'rounded-md border border-spruce px-4 py-2 text-spruce',
    'Detect',
  );
  const warmButton = el(
    'button',
    'rounded-md border border-spruce px-4 py-2 text-spruce',
    'Load model',
  );
  const benchButton = el(
    'button',
    'rounded-md border border-spruce px-4 py-2 text-spruce',
    'Benchmark 50/150/300 words',
  );
  for (const button of [detectButton, warmButton, benchButton])
    button.type = 'button';
  buttons.append(detectButton, warmButton, benchButton);
  app.append(input, buttons, status, output);

  const busy = (on: boolean): void => {
    for (const button of [detectButton, warmButton, benchButton])
      button.disabled = on;
  };
  const fail = (error: unknown): void => {
    status.textContent = error instanceof Error ? error.message : 'failed';
  };

  warmButton.addEventListener('click', () => {
    busy(true);
    status.textContent = 'Loading…';
    const start = performance.now();
    void messenger
      .send('ner.warm', {}, { timeoutMs: REQUEST_TIMEOUT_MS })
      .then((result) => {
        if (!result.ok) throw new Error(`messaging: ${result.error}`);
        if (result.value.status === 'error')
          throw new Error(`NER: ${result.value.code}`);
        status.textContent = `Model ready: load ${result.value.loadMs.toFixed(0)} ms in the worker, ${(performance.now() - start).toFixed(0)} ms in all · threads ${result.value.threads.toString()} · cross-origin isolated ${result.value.crossOriginIsolated ? 'yes' : 'no'}`;
        status.dataset.result = JSON.stringify({
          total: performance.now() - start,
          ...result.value,
        });
      })
      .catch(fail)
      .finally(() => {
        busy(false);
      });
  });

  detectButton.addEventListener('click', () => {
    busy(true);
    status.textContent = 'Detecting…';
    const text = input.value;
    const start = performance.now();
    void detect(text)
      .then((detected) => {
        status.textContent = `${(detected.results[0]?.spans.length ?? 0).toString()} spans · ${detected.windows.toString()} windows · ${detected.tokens.toString()} tokens · load ${detected.timings.loadMs.toFixed(0)} ms · inference ${detected.timings.inferMs.toFixed(0)} ms · round trip ${(performance.now() - start).toFixed(0)} ms`;
        output.replaceChildren(renderSpans(text, detected));
      })
      .catch(fail)
      .finally(() => {
        busy(false);
      });
  });

  benchButton.addEventListener('click', () => {
    busy(true);
    const texts = benchTexts();
    const results: Record<
      string,
      { inference: TimingSummary; roundTrip: TimingSummary }
    > = {};
    void (async () => {
      output.replaceChildren();
      for (const size of BENCH_WORD_TARGETS) {
        const text = texts[size];
        status.textContent = `Benchmark: ${size.toString()} words, warm-up…`;
        await detect(text);
        const inference: number[] = [];
        const roundTrip: number[] = [];
        for (let i = 0; i < WARM_RUNS; i += 1) {
          status.textContent = `Benchmark: ${size.toString()} words, run ${(i + 1).toString()}/${WARM_RUNS.toString()}`;
          const start = performance.now();
          const detected = await detect(text);
          roundTrip.push(performance.now() - start);
          inference.push(detected.timings.inferMs);
        }
        const summary = {
          inference: summarise(inference),
          roundTrip: summarise(roundTrip),
        };
        results[size.toString()] = summary;
        output.append(
          el(
            'h2',
            'mt-4 text-base font-medium text-spruce',
            `${wordCount(text).toString()} words`,
          ),
          renderSummary('Inference (worker)', summary.inference),
          renderSummary('Round trip (page → worker → page)', summary.roundTrip),
        );
      }
      status.textContent = 'Benchmark done.';
      status.dataset.result = JSON.stringify(results);
    })()
      .catch(fail)
      .finally(() => {
        busy(false);
      });
  });
}

main();
