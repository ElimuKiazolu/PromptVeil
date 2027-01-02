/**
 * Answer quality, PromptVeil condition (P13): each task of the answer set
 * is typed into a new chat on the local copy of ChatGPT with the extension
 * in headless Chrome (never the real site). The extension masks it as it
 * would for a user; the copy's "AI" is the evaluation's answer model,
 * asked through the Gemini API with exactly the prompt the copy received;
 * the reply is shown in the page, the extension restores it, and the
 * restored text is read back from the page: the answer as the user sees it.
 *
 * Also recorded per task: the masked prompt, the model's raw answer, which
 * inserted values left the browser as written (the detector missed them),
 * and stand-ins still visible after restoration (a value's stand-in found
 * in the page's reply). Every request the copy received is searched for
 * the values the extension masked (they must never arrive).
 *
 * Appends to eval/answer/standins.jsonl (one line per task; a later run
 * continues after the tasks already there). Needs GEMINI_API_KEY.
 *
 *   node tests/e2e/eval-answer.ts [--no-build] [--limit N]
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import {
  ANSWER_MODEL,
  PATHS,
  TASKS_SHA256,
} from '../../scripts/answer/config.ts';
import {
  generate,
  JsonlCache,
  type Generation,
} from '../../scripts/answer/gemini.ts';
import { buildTasks, taskFile, type Task } from '../../scripts/answer/tasks.ts';
import { buildForE2e, e2eExtensionDir } from './build.ts';
import { carries } from './checks/common.ts';
import { launch, sleep, type Tab } from './support/browser.ts';
import { startSite } from './support/site.ts';

function valueOf(flag: string, fallback: string): string {
  const i = process.argv.indexOf(flag);
  return i === -1 ? fallback : (process.argv[i + 1] ?? fallback);
}

const limit = Number(valueOf('--limit', 'Infinity'));
/** ms for the reply to arrive (the API may wait out a rate limit). */
const REPLY_WAIT_MS = 10 * 60_000;
/** The reply counts as restored once its text is unchanged this long. */
const STABLE_MS = 2_000;

export interface StandInRecord {
  readonly id: string;
  /** The prompt as the copy received it. */
  readonly masked: string;
  /** The answer model's reply to it, as sent to the page. */
  readonly raw: string;
  readonly modelVersion: string;
  /** The reply as the page shows it after restoration. */
  readonly restored: string;
  /** Slots whose value left the browser as written. */
  readonly sentAsWritten: readonly string[];
  /** The user's message shown with the real values. */
  readonly userShown: boolean;
}

const tasks = buildTasks();
if (taskFile(tasks).sha256 !== TASKS_SHA256) {
  throw new Error('the task set changed; update TASKS_SHA256 on purpose');
}
const done = new Set<string>();
if (existsSync(PATHS.standIns)) {
  for (const line of readFileSync(PATHS.standIns, 'utf8').split('\n')) {
    if (line.trim() !== '') done.add((JSON.parse(line) as StandInRecord).id);
  }
}
const todo = tasks.filter((task) => !done.has(task.id)).slice(0, limit);
console.log(`${done.size.toString()} done, ${todo.length.toString()} to run`);
if (todo.length === 0) process.exit(0);

if (!process.argv.includes('--no-build')) {
  console.log('building .output/chrome-mv3-e2e …');
  await buildForE2e();
}

const cache = new JsonlCache<Generation>(PATHS.generations);
const site = await startSite();
const harness = await launch(site, e2eExtensionDir());

/** The task being sent, and what its request carried. */
let current: {
  task: Task;
  masked: string | null;
  generation: Generation | null;
} | null = null;

site.replyWith(async (prompt) => {
  const turn = current;
  if (turn === null) return null;
  turn.masked = prompt;
  turn.generation = await generate(cache, { model: ANSWER_MODEL, prompt });
  return { text: turn.generation.text };
});

/** The texts of the thread's messages (user and reply slots). */
const slots = (tab: Tab): Promise<string[]> =>
  tab.page.$$eval('#thread [data-slot]', (nodes) =>
    nodes.map((node) => node.textContent),
  );

/** Waits for the reply, then until its text stops changing. */
async function restoredReply(tab: Tab): Promise<string[]> {
  const until = Date.now() + REPLY_WAIT_MS;
  let last: string[] = [];
  let since = Date.now();
  for (;;) {
    const now = await slots(tab);
    if (now.length >= 2) {
      if (JSON.stringify(now) !== JSON.stringify(last)) {
        last = now;
        since = Date.now();
      } else if (Date.now() - since >= STABLE_MS) {
        return now;
      }
    }
    if (Date.now() > until) throw new Error('no reply in time');
    await sleep(250);
  }
}

const masked = new Set<string>();
try {
  const tab = await harness.openTab();
  for (const [n, task] of todo.entries()) {
    current = { task, masked: null, generation: null };
    await tab.newChat();
    await tab.type(task.prompt);
    await sleep(500);
    await tab.page.keyboard.press('Enter');
    const [user = '', reply = ''] = await restoredReply(tab);
    const { generation } = current;
    const sent = current.masked;
    if (sent === null || generation === null) {
      throw new Error(`${task.id}: the copy received no message`);
    }
    const sentAsWritten = task.values
      .filter((value) => carries(sent, value.value))
      .map((value) => value.slot);
    for (const value of task.values) {
      if (!sentAsWritten.includes(value.slot)) masked.add(value.value);
    }
    const record: StandInRecord = {
      id: task.id,
      masked: sent,
      raw: generation.text,
      modelVersion: generation.modelVersion,
      restored: reply,
      sentAsWritten,
      userShown: user === task.prompt,
    };
    appendFileSync(PATHS.standIns, JSON.stringify(record) + '\n');
    console.log(
      `${(n + 1).toString()}/${todo.length.toString()} ${task.id}` +
        (sentAsWritten.length > 0
          ? ` as written: ${sentAsWritten.join(',')}`
          : ''),
    );
  }
  current = null;
  await tab.close();
} finally {
  site.replyWith(null);
  await harness.close();
  await site.close();
}

// Masked values must never reach the site, in any request.
let leaks = 0;
for (const request of site.requests) {
  const text = `${request.url}\n${request.body}`;
  for (const value of masked) if (carries(text, value)) leaks += 1;
}
console.log(
  `requests searched: ${site.requests.length.toString()}, masked values found: ${leaks.toString()}`,
);
if (leaks > 0) process.exitCode = 1;
