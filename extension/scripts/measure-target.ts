/**
 * Measurement kit for the target device (P7.3): one command that measures
 * NER and send timings, thread counts and memory on this machine and writes
 * a dated report.
 *
 *   cd extension
 *   npm ci
 *   npm run models:fetch
 *   npm run measure:target            (about 10–30 minutes; leave the laptop
 *                                      plugged in and idle while it runs)
 *   npm run measure:target -- --runs 5   fewer sends per size (quicker)
 *
 * It builds a bundled development build (dev logs on, cross-origin isolated
 * like production) into .output/chrome-mv3-measure, starts headless Chrome
 * with a fresh temporary profile (never your own Chrome profile, never
 * .output/chrome-mv3-dev) against a local copy of chatgpt.com (no request
 * leaves the machine; nothing is sent to the real site), and writes
 * <date>-target.md and .json to the reports folder: .measurements/ (local
 * only, git-ignored) unless a local .measure.json (git-ignored too) names
 * another: {"reportsDir": "<absolute path>"}.
 *
 * All text it types is fictional (names from the stand-in word lists).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { cpus, freemem, platform, release, totalmem } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { Page, Target } from 'puppeteer-core';
import { NER_MODEL_ID } from '../src/shared/ner-model.ts';
import {
  NER_LOAD_STALL_MS,
  NER_OFFSCREEN_START_MS,
  NER_WINDOW_STALL_MS,
} from '../src/shared/ner-constants.ts';
import {
  EDITOR,
  launch,
  sleep,
  waitFor,
  type Harness,
  type Tab,
} from '../tests/e2e/support/browser.ts';
import { SITE_HOST, startSite } from '../tests/e2e/support/site.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const OUT_DIR = 'chrome-mv3-measure';
const CONFIG_FILE = fileURLToPath(new URL('../.measure.json', import.meta.url));
const DEFAULT_REPORTS = fileURLToPath(
  new URL('../.measurements/', import.meta.url),
);

/** The reports folder (see the header), ending in a path separator. */
function reportsDir(): string {
  if (!existsSync(CONFIG_FILE)) return DEFAULT_REPORTS;
  const parsed = JSON.parse(readFileSync(CONFIG_FILE, 'utf8')) as {
    reportsDir?: unknown;
  };
  if (typeof parsed.reportsDir !== 'string' || parsed.reportsDir === '')
    return DEFAULT_REPORTS;
  return /[\\/]$/u.test(parsed.reportsDir)
    ? parsed.reportsDir
    : `${parsed.reportsDir}/`;
}
const REPORTS = reportsDir();
const SIZES = [50, 150, 300] as const;
/** NFR2: p95 added latency for ≤ 300 words; the rules-only path. */
const NFR2_NER_MS = 1500;
const NFR2_RULES_MS = 50;
/** NFR3: extra RAM and first model load. */
const NFR3_RAM_MB = 350;
const NFR3_LOAD_MS = 5000;
/** How far the stall limits must stay above what a healthy device needs. */
const LOAD_MARGIN = 10;
const WINDOW_MARGIN = 4;

const runsArg = process.argv.indexOf('--runs');
const RUNS = runsArg === -1 ? 10 : Number(process.argv[runsArg + 1] ?? 10);
/** `--no-topics`: leave out the private-topic section (FB-1.4). */
const TOPICS = !process.argv.includes('--no-topics');

// ------------------------------------------------------------- helpers

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return (
    sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? NaN
  );
}

interface Stat {
  n: number;
  p50: number;
  p95: number;
  max: number;
}

const stat = (values: readonly number[]): Stat => ({
  n: values.length,
  p50: percentile(values, 0.5),
  p95: percentile(values, 0.95),
  max: values.length === 0 ? NaN : Math.max(...values),
});

const ms = (value: number): string =>
  Number.isFinite(value) ? value.toFixed(0) : 'n/a';
const mb = (bytes: number | null): string =>
  bytes === null ? 'n/a' : (bytes / 2 ** 20).toFixed(0);

/** A dev-log number field (` name=12.3`). */
function field(line: string, name: string): number {
  const match = new RegExp(`(?:^| )${name}=([\\d.]+)`).exec(line);
  return match?.[1] === undefined ? NaN : Number(match[1]);
}

/**
 * Private bytes and working set of the browser and all its child processes
 * (Windows: CIM; Linux: /proc). Null where neither is available.
 */
function processTreeBytes(
  rootPid: number,
): { private: number; working: number } | null {
  if (platform() === 'win32') {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,PrivatePageCount,WorkingSetSize | ConvertTo-Json -Compress',
      ],
      { encoding: 'utf8', maxBuffer: 64 << 20 },
    );
    const list = JSON.parse(out) as {
      ProcessId: number;
      ParentProcessId: number;
      PrivatePageCount: number;
      WorkingSetSize: number;
    }[];
    const children = new Map<number, number[]>();
    for (const p of list) {
      children.set(p.ParentProcessId, [
        ...(children.get(p.ParentProcessId) ?? []),
        p.ProcessId,
      ]);
    }
    const byId = new Map(list.map((p) => [p.ProcessId, p]));
    let priv = 0;
    let working = 0;
    const stack = [rootPid];
    const seen = new Set<number>();
    while (stack.length > 0) {
      const pid = stack.pop() ?? 0;
      if (seen.has(pid)) continue;
      seen.add(pid);
      const self = byId.get(pid);
      if (self) {
        priv += self.PrivatePageCount;
        working += self.WorkingSetSize;
      }
      stack.push(...(children.get(pid) ?? []));
    }
    return { private: priv, working };
  }
  if (platform() === 'linux') {
    const tree = execFileSync('ps', ['-o', 'pid=,ppid=,rss=', '-e'], {
      encoding: 'utf8',
    });
    const rows = tree
      .trim()
      .split('\n')
      .map((l) => l.trim().split(/\s+/u).map(Number));
    const seen = new Set<number>([rootPid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [pid = 0, ppid = 0] of rows) {
        if (seen.has(ppid) && !seen.has(pid)) {
          seen.add(pid);
          changed = true;
        }
      }
    }
    const rss = rows.reduce(
      (sum, [pid = 0, , kb = 0]) => sum + (seen.has(pid) ? kb * 1024 : 0),
      0,
    );
    return { private: rss, working: rss };
  }
  return null;
}

/** The browser's own figure for the NER offscreen document and its workers. */
async function offscreenBytes(h: Harness): Promise<number | null> {
  const target = h.browser
    .targets()
    .find((t: Target) => t.url().includes('/offscreen-ner.html'));
  if (target === undefined) return null;
  const session = await target.createCDPSession();
  try {
    const result = await session.send('Runtime.evaluate', {
      expression:
        'performance.measureUserAgentSpecificMemory().then((r) => r.bytes)',
      awaitPromise: true,
      returnByValue: true,
    });
    const value: unknown = result.result.value;
    return typeof value === 'number' ? value : null;
  } finally {
    await session.detach();
  }
}

/** Fictional text of about `words` words with names, different per `seed`. */
function fictionalText(words: number, seed: number): string {
  const data = JSON.parse(
    readFileSync(`${ROOT}public/data/en_GB.json`, 'utf8'),
  ) as {
    given: { female: string[]; male: string[] };
    family: { any: string[] };
  };
  let a = seed + 1;
  const next = (): number => {
    a = (a * 1103515245 + 12345) % 2147483648;
    return a / 2147483648;
  };
  const pick = (list: readonly string[]): string =>
    list[Math.floor(next() * list.length)] ?? '';
  const given = [...data.given.female, ...data.given.male];
  const person = (): string => `${pick(given)} ${pick(data.family.any)}`;
  const sentences = [
    () =>
      `${person()} asked me to summarise the meeting about the new budget for the coming quarter.`,
    () =>
      `Please draft a short reply to ${person()} that thanks them for the report and lists the next steps.`,
    () =>
      `The team agreed that ${person()} will review the contract before it goes to legal on Friday.`,
    () =>
      `We still need numbers from finance, and ${person()} offered to collect them by the end of the week.`,
    () =>
      `Could you also suggest three questions for the call with ${person()} on Monday morning?`,
  ];
  const out: string[] = [];
  let count = 0;
  let i = seed;
  while (count < words) {
    const sentence = sentences[i % sentences.length]?.() ?? '';
    out.push(sentence);
    count += sentence.split(' ').length;
    i += 1;
  }
  return out.join(' ');
}

/** Replaces the composer's text with `text` in one input event (as a paste would). */
async function insert(page: Page, text: string): Promise<void> {
  await clearEditor(page);
  await page.keyboard.sendCharacter(text);
}

async function clearEditor(page: Page): Promise<void> {
  await page.bringToFront();
  await page.focus(EDITOR);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
}

/**
 * A new chat in a freshly loaded page. The request safety net remembers the
 * values masked in a page across its chats; a fresh page keeps one
 * measurement from depending on the values of the ones before it.
 */
async function freshChat(h: Harness, tab: Tab): Promise<void> {
  const mark = h.logs.mark();
  await tab.page.goto(`https://${SITE_HOST}/`, { waitUntil: 'load' });
  await h.logs.waitFor(/ warmup\.done/u, mark, 60_000, 'page');
}

/** Sends what the composer holds and waits until the new chat has its ID. */
async function pressSend(h: Harness, tab: Tab, mark: number): Promise<string> {
  await tab.page.keyboard.press('Enter');
  const line = await h.logs.waitFor(
    / send\.(masked|blocked) /u,
    mark,
    120_000,
    'page',
  );
  if (line.text.includes(' send.blocked '))
    throw new Error(`send blocked: ${line.text}`);
  await waitFor(() => tab.conversationId(), 20_000, 'conversation id');
  return line.text;
}

// ----------------------------------------------------------------- run

async function measure(): Promise<void> {
  const modelFile = `${ROOT}public/models/${NER_MODEL_ID}/onnx/model_quantized.onnx`;
  if (!existsSync(modelFile)) {
    throw new Error(
      'The model files are missing: run `npm run models:fetch` first.',
    );
  }
  console.log(`building .output/${OUT_DIR} …`);
  process.env.NODE_ENV = 'development';
  const { build } = await import('wxt');
  await build({ root: ROOT, mode: 'development', outDirTemplate: OUT_DIR });

  const site = await startSite();
  const h = await launch(site, `${ROOT}.output/${OUT_DIR}`);
  const pid = h.browser.process()?.pid ?? null;
  const tree = () => (pid === null ? null : processTreeBytes(pid));
  const notes: string[] = [];
  try {
    const worker = await h.worker();
    /** The extension's settings in chrome.storage.local, set as the options page will. */
    interface LocalArea {
      set(items: Record<string, unknown>): Promise<void>;
      remove(key: string): Promise<void>;
    }
    const setStorage = (items: Record<string, unknown>) =>
      worker.evaluate(async (values) => {
        const chromeApi = Reflect.get(globalThis, 'chrome') as {
          storage: { local: LocalArea };
        };
        await chromeApi.storage.local.set(values);
      }, items);
    const removeStorage = (key: string) =>
      worker.evaluate(async (name) => {
        const chromeApi = Reflect.get(globalThis, 'chrome') as {
          storage: { local: LocalArea };
        };
        await chromeApi.storage.local.remove(name);
      }, key);
    /** Development build only: the service worker's thread switch. */
    const setThreads = (count: number | null) =>
      worker.evaluate(async (value) => {
        const dev = Reflect.get(globalThis, 'promptveilDev') as {
          nerThreads(threads: number | null): Promise<void>;
        };
        await dev.nerThreads(value);
      }, count);

    // Review off (the options page's mode): a span the model only finds
    // "possible" is masked without opening the Review panel, which would
    // wait for a click. The timings measure the send, not a decision.
    await setStorage({ mode: 'off' });

    const tab = await h.openTab();
    await tab.newChat();
    await sleep(3000);
    const before = tree();

    // Cold model load (first focus in the composer warms the model).
    let mark = h.logs.mark();
    await tab.page.focus(EDITOR);
    const warmed = await h.logs.waitFor(
      / ner\.warmed /u,
      mark,
      180_000,
      'page',
    );
    const coldLoadMs = field(warmed.text, 'ms');
    await sleep(2000);
    const afterLoad = tree();
    const offscreenAfterLoad = await offscreenBytes(h);

    // Send timings per size: NER at the typing pause, Send with the cache
    // warm, and Send with sentences not seen before.
    const sizes: Record<
      string,
      { pause: Stat; warm: Stat; cold: Stat; coldNer: Stat }
    > = {};
    let seed = 1;
    for (const words of SIZES) {
      const pause: number[] = [];
      const warm: number[] = [];
      const cold: number[] = [];
      const coldNer: number[] = [];
      for (let run = 0; run < RUNS; run += 1) {
        await freshChat(h, tab);
        mark = h.logs.mark();
        await insert(tab.page, fictionalText(words, (seed += 1)));
        const batch = await h.logs.waitFor(
          / ner\.batch /u,
          mark,
          120_000,
          'page',
        );
        pause.push(field(batch.text, 'ms'));
        await sleep(200);
        const sendMark = h.logs.mark();
        warm.push(field(await pressSend(h, tab, sendMark), 'total'));

        await freshChat(h, tab);
        mark = h.logs.mark();
        await insert(tab.page, fictionalText(words, (seed += 1)));
        cold.push(field(await pressSend(h, tab, mark), 'total'));
        const nerLine = h.logs
          .since(mark, 'page')
          .find((line) => line.text.includes(' ner.batch '));
        coldNer.push(nerLine === undefined ? NaN : field(nerLine.text, 'ms'));
        process.stdout.write('.');
      }
      sizes[words.toString()] = {
        pause: stat(pause),
        warm: stat(warm),
        cold: stat(cold),
        coldNer: stat(coldNer.filter(Number.isFinite)),
      };
      console.log(` ${words.toString()} words done`);
    }
    const afterWork = tree();
    const offscreenAfterWork = await offscreenBytes(h);

    // Rules only: names, organisations and addresses switched off, so the
    // model is not asked; a prompt with an email and a phone number.
    await setStorage({
      entityTypes: { PERSON: false, ORG: false, ADDRESS: false },
    });
    await sleep(500);
    const rules: number[] = [];
    for (let run = 0; run < RUNS; run += 1) {
      await freshChat(h, tab);
      mark = h.logs.mark();
      await insert(
        tab.page,
        `Please write to test.user${run.toString()}@example.com or call 020 7946 0${(100 + run).toString()} about the plan.`,
      );
      await sleep(600);
      await pressSend(h, tab, mark);
      const timing = h.logs
        .since(mark, 'page')
        .find((line) => line.text.includes(' pipeline.timing '));
      rules.push(timing === undefined ? NaN : field(timing.text, 'total'));
    }
    await removeStorage('entityTypes');
    await sleep(500);
    console.log('rules-only done');

    // Private topics (FB-1.4): two topics defined; the sentence-embedding
    // model loads with the first draft that needs it. 300-word sends after
    // a typing pause (embeddings cached) and sent at once.
    const topics = (add: boolean) =>
      worker.evaluate(async (adding) => {
        const dev = Reflect.get(globalThis, 'promptveilDev') as {
          addConcept(topic: Record<string, unknown>): Promise<string>;
          removeConcepts(): Promise<number>;
        };
        if (!adding) {
          await dev.removeConcepts();
          return;
        }
        for (const label of ['health', 'the merger']) {
          await dev.addConcept({
            label,
            description:
              label === 'health'
                ? 'My own health: conditions, treatment and doctors.'
                : 'Our planned acquisition of a competitor.',
            keywords: label === 'health' ? ['biopsy'] : ['Falcon deal'],
            examples: [],
            action: 'mask',
            standIn: `[a private ${label} matter]`,
            profile: null,
          });
        }
      }, add);
    const measureTopics = async () => {
      await topics(true);
      await sleep(1000);
      await freshChat(h, tab);
      mark = h.logs.mark();
      await insert(tab.page, fictionalText(300, (seed += 1)));
      const firstEmbed = await h.logs.waitFor(
        / ner\.embed /u,
        mark,
        180_000,
        'page',
      );
      const embedFirstMs = field(firstEmbed.text, 'ms');
      await sleep(500);
      await pressSend(h, tab, h.logs.mark());
      const topicPause: number[] = [];
      const topicWarm: number[] = [];
      const topicCold: number[] = [];
      for (let run = 0; run < RUNS; run += 1) {
        await freshChat(h, tab);
        mark = h.logs.mark();
        await insert(tab.page, fictionalText(300, (seed += 1)));
        const embedded = await h.logs.waitFor(
          / ner\.embed /u,
          mark,
          120_000,
          'page',
        );
        topicPause.push(field(embedded.text, 'ms'));
        await h.logs.waitFor(/ ner\.batch /u, mark, 120_000, 'page');
        await sleep(400);
        topicWarm.push(field(await pressSend(h, tab, h.logs.mark()), 'total'));
        await freshChat(h, tab);
        mark = h.logs.mark();
        await insert(tab.page, fictionalText(300, (seed += 1)));
        topicCold.push(field(await pressSend(h, tab, mark), 'total'));
        process.stdout.write('.');
      }
      const afterTopics = tree();
      await topics(false);
      await sleep(500);
      console.log(' topics done');
      return {
        embedFirstMs,
        pause: stat(topicPause),
        warm: stat(topicWarm),
        cold: stat(topicCold),
        afterTopics,
      };
    };
    const measured = TOPICS ? await measureTopics() : null;
    const empty = stat([]);
    const topicStats = measured ?? {
      embedFirstMs: NaN,
      pause: empty,
      warm: empty,
      cold: empty,
      afterTopics: null,
    };
    const afterTopics = topicStats.afterTopics;

    // Thread counts: the model restarted with each count, then a cold load,
    // 300-word NER runs and the memory after them.
    const cores = cpus().length;
    const threads: {
      threads: number;
      load: number;
      ner300: Stat;
      treePrivate: number | null;
      offscreen: number | null;
    }[] = [];
    for (const count of [1, 2, 3, 4]) {
      if (count > cores) continue;
      await setThreads(count);
      await sleep(1500);
      await tab.page.reload({ waitUntil: 'load' });
      await sleep(1500);
      const baseline = tree();
      mark = h.logs.mark();
      await tab.page.focus(EDITOR);
      const warmedLine = await h.logs.waitFor(
        / ner\.warmed /u,
        mark,
        180_000,
        'page',
      );
      const ner300: number[] = [];
      for (let run = 0; run < Math.max(3, Math.floor(RUNS / 2)); run += 1) {
        mark = h.logs.mark();
        await insert(tab.page, fictionalText(300, (seed += 1)));
        const batch = await h.logs.waitFor(
          / ner\.batch /u,
          mark,
          180_000,
          'page',
        );
        ner300.push(field(batch.text, 'ms'));
        await clearEditor(tab.page);
        await sleep(400);
      }
      const after = tree();
      threads.push({
        threads: count,
        load: field(warmedLine.text, 'ms'),
        ner300: stat(ner300),
        treePrivate:
          after === null || baseline === null
            ? null
            : after.private - baseline.private,
        offscreen: await offscreenBytes(h),
      });
      console.log(`${count.toString()} thread(s) done`);
    }
    await setThreads(null);

    // ------------------------------------------------------- report
    const loads = [coldLoadMs, ...threads.map((t) => t.load)].filter(
      Number.isFinite,
    );
    const slowestLoad = Math.max(...loads);
    const slowestBatch = Math.max(
      ...Object.values(sizes).flatMap((s) => [s.pause.max, s.coldNer.max]),
      ...threads.map((t) => t.ner300.max),
    );
    const ram = (a: { private: number } | null) =>
      a === null || before === null ? null : a.private - before.private;
    const suggest = (current: number, needed: number, name: string): string => {
      if (!Number.isFinite(needed) || needed <= current) {
        return `${name} ${ms(current)} ms: OK (needs ≥ ${ms(needed)} ms)`;
      }
      const raised = Math.ceil(needed / 5000) * 5000;
      return `${name} ${ms(current)} ms: RAISE to ${ms(raised)} ms (needs ≥ ${ms(needed)} ms)`;
    };
    const s300 = sizes['300'];
    const verdicts = {
      nfr2Warm300: (s300?.warm.p95 ?? Infinity) <= NFR2_NER_MS,
      nfr2Cold300: (s300?.cold.p95 ?? Infinity) <= NFR2_NER_MS,
      nfr2Rules: percentile(rules, 0.95) <= NFR2_RULES_MS,
      nfr3Ram: (ram(afterLoad) ?? Infinity) <= NFR3_RAM_MB * 2 ** 20,
      nfr3Load: coldLoadMs <= NFR3_LOAD_MS,
      topicsWarm300: measured === null || topicStats.warm.p95 <= NFR2_NER_MS,
      topicsCold300: measured === null || topicStats.cold.p95 <= NFR2_NER_MS,
    };
    const timeouts = [
      suggest(
        NER_LOAD_STALL_MS,
        slowestLoad * LOAD_MARGIN,
        'NER_LOAD_STALL_MS',
      ),
      suggest(
        NER_WINDOW_STALL_MS,
        slowestBatch * WINDOW_MARGIN,
        'NER_WINDOW_STALL_MS',
      ),
      `NER_OFFSCREEN_START_MS ${ms(NER_OFFSCREEN_START_MS)} ms: not measured separately (part of the cold load)`,
    ];
    const chromeVersion = await h.browser.version();
    const now = new Date();
    // Local time: the report is read on the machine it was made on.
    const two = (n: number): string => n.toString().padStart(2, '0');
    const localDate = `${now.getFullYear().toString()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
    const localTime = `${two(now.getHours())}:${two(now.getMinutes())}`;
    const stamp = `${localDate}-${localTime.replace(':', '')}`;
    const machine = {
      cpu: cpus()[0]?.model ?? 'unknown',
      logicalCores: cores,
      ramGb: Number((totalmem() / 2 ** 30).toFixed(1)),
      freeRamGbAtStart: Number((freemem() / 2 ** 30).toFixed(1)),
      os: `${platform()} ${release()}`,
      chrome: chromeVersion,
    };
    const json = {
      date: now.toISOString(),
      model: NER_MODEL_ID,
      runs: RUNS,
      machine,
      coldLoadMs,
      memory: {
        treePrivateBefore: before?.private ?? null,
        treePrivateAfterLoad: afterLoad?.private ?? null,
        treePrivateAfterWork: afterWork?.private ?? null,
        treeWorkingAfterWork: afterWork?.working ?? null,
        offscreenAfterLoad,
        offscreenAfterWork,
      },
      sizes,
      rulesOnly: stat(rules),
      topics: {
        ...topicStats,
        treePrivateAfter: afterTopics?.private ?? null,
      },
      threads,
      verdicts,
      timeouts,
      notes,
    };
    const pass = (ok: boolean): string => (ok ? 'PASS' : 'FAIL');
    const row = (label: string, s: Stat | undefined): string =>
      `| ${label} | ${ms(s?.p50 ?? NaN)} | ${ms(s?.p95 ?? NaN)} | ${ms(s?.max ?? NaN)} |`;
    const md = `# Target-device measurements, ${localDate} ${localTime}

How to run (on the target laptop, in \`extension/\`, plugged in, nothing else running): \`npm ci\`, \`npm run models:fetch\`, then \`npm run measure:target\` (about 10–30 minutes). It builds .output/${OUT_DIR}, uses headless Chrome with a fresh temporary profile and a local copy of chatgpt.com (nothing leaves the machine), types only fictional text, and writes this report and its JSON to extension/.measurements/ (or the folder a local .measure.json names).

NER model: \`${NER_MODEL_ID}\`. Review mode off for the run (possible spans masked without the panel).

## Machine

| CPU | Logical cores | RAM | Free RAM at start | OS | Chrome |
| --- | ---: | ---: | ---: | --- | --- |
| ${machine.cpu} | ${cores.toString()} | ${machine.ramGb.toString()} GB | ${machine.freeRamGbAtStart.toString()} GB | ${machine.os} | ${machine.chrome} |

## Verdicts

| Requirement | Measured | Result |
| --- | --- | --- |
| NFR2: Send p95 ≤ ${NFR2_NER_MS.toString()} ms, 300 words, after a typing pause (sentences cached) | ${ms(s300?.warm.p95 ?? NaN)} ms | ${pass(verdicts.nfr2Warm300)} |
| NFR2: Send p95 ≤ ${NFR2_NER_MS.toString()} ms, 300 words sent at once (no pause) | ${ms(s300?.cold.p95 ?? NaN)} ms | ${pass(verdicts.nfr2Cold300)} |
| NFR2: rules-only pipeline p95 ≤ ${NFR2_RULES_MS.toString()} ms | ${ms(percentile(rules, 0.95))} ms | ${pass(verdicts.nfr2Rules)} |
| NFR3: extra RAM ≤ ${NFR3_RAM_MB.toString()} MB (browser process tree, private bytes, after the model loaded) | ${mb(ram(afterLoad))} MB | ${pass(verdicts.nfr3Ram)} |
| NFR3: first model load ≤ ${NFR3_LOAD_MS.toString()} ms | ${ms(coldLoadMs)} ms | ${pass(verdicts.nfr3Load)} |
| NFR2 with two private topics (FB-1.4): Send p95 ≤ ${NFR2_NER_MS.toString()} ms, 300 words, after a typing pause | ${measured === null ? 'not measured (--no-topics)' : `${ms(topicStats.warm.p95)} ms`} | ${measured === null ? '–' : pass(verdicts.topicsWarm300)} |
| NFR2 with two private topics: Send p95 ≤ ${NFR2_NER_MS.toString()} ms, 300 words sent at once | ${measured === null ? 'not measured (--no-topics)' : `${ms(topicStats.cold.p95)} ms`} | ${measured === null ? '–' : pass(verdicts.topicsCold300)} |

NER timeouts (src/shared/ner-constants.ts; slowest load ${ms(slowestLoad)} ms × ${LOAD_MARGIN.toString()}, slowest NER request ${ms(slowestBatch)} ms × ${WINDOW_MARGIN.toString()}, a whole request taken as an upper bound for one window):

${timeouts.map((line) => `- ${line}`).join('\n')}

## Sends (ms, ${RUNS.toString()} runs per size, default threads)

| Case | p50 | p95 | max |
| --- | ---: | ---: | ---: |
${SIZES.map((w) => {
  const s = sizes[w.toString()];
  return [
    row(`${w.toString()} words: NER at the typing pause`, s?.pause),
    row(`${w.toString()} words: Send, sentences cached`, s?.warm),
    row(`${w.toString()} words: Send, sentences not seen before`, s?.cold),
    row(`${w.toString()} words: its NER request`, s?.coldNer),
  ].join('\n');
}).join('\n')}
${row('Rules only (email and phone, model not asked): pipeline', stat(rules))}

## Private topics (FB-1.4; ms, ${RUNS.toString()} runs, 300 words, two topics)

First embedding request (the sentence-embedding model loads in it): ${ms(topicStats.embedFirstMs)} ms. Extra private RAM of the browser process tree after these sends, against before the NER model loaded: ${mb(afterTopics === null || before === null ? null : afterTopics.private - before.private)} MB.

| Case | p50 | p95 | max |
| --- | ---: | ---: | ---: |
${row('Embeddings at the typing pause (every sentence of the draft)', topicStats.pause)}
${row('Send, sentences already checked', topicStats.warm)}
${row('Send, sentences not seen before', topicStats.cold)}

## Model load and memory

| | Value |
| --- | ---: |
| First model load | ${ms(coldLoadMs)} ms |
| Browser process tree, private, before the model | ${mb(before?.private ?? null)} MB |
| … after loading (extra) | +${mb(ram(afterLoad))} MB |
| … after the send workload (extra; includes the pages the kit opened, one per measured chat) | +${mb(ram(afterWork))} MB |
| … working set after the workload (total) | ${mb(afterWork?.working ?? null)} MB |
| Browser's own figure, NER document and its workers, after load | ${mb(offscreenAfterLoad)} MB |
| … after the workload (the model does not grow if this stays near the figure after load) | ${mb(offscreenAfterWork)} MB |

## Thread counts (model restarted for each)

| Threads | Model load (ms) | 300 words NER p50 | p95 | Extra private RAM (MB) | Browser's figure (MB) |
| ---: | ---: | ---: | ---: | ---: | ---: |
${threads
  .map(
    (t) =>
      `| ${t.threads.toString()} | ${ms(t.load)} | ${ms(t.ner300.p50)} | ${ms(t.ner300.p95)} | ${mb(t.treePrivate)} | ${mb(t.offscreen)} |`,
  )
  .join('\n')}

The extension uses min(4, cores − 1) threads with cross-origin isolation (${Math.min(4, Math.max(1, cores - 1)).toString()} here).
`;
    mkdirSync(REPORTS, { recursive: true });
    const base = `${REPORTS}${stamp}-target`;
    writeFileSync(`${base}.md`, md);
    writeFileSync(`${base}.json`, `${JSON.stringify(json, null, 2)}\n`);
    console.log(`report: ${base}.md`);
  } catch (error) {
    // The last dev-log lines (codes, counts and timings only) explain most
    // failures; include them when reporting one.
    console.error('The measurement stopped. Last log lines:');
    for (const line of h.logs.lines.slice(-40)) {
      console.error(`${line.source} ${line.text}`);
    }
    throw error;
  } finally {
    await h.close();
    await site.close();
  }
}

await measure();
