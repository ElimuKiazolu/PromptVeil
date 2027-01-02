/**
 * Live HAR leak test on ChatGPT (P13), through the live harness: the steps
 * of the owner's HAR procedure, sent with the extension on the dedicated
 * profile, every request of every page captured, a sanitised HAR written
 * from the capture, and both the harness audit and the HAR scanner run on
 * it.
 *
 * Steps, in one new chat: four fictional prompts (a name, an email address,
 * a phone number, a published test card number and a German tax ID that
 * is a documented valid example), a rename to a title with the name, a
 * reload and the chat opened again.
 *
 * The HAR holds only what the browser sent: each request's method, URL and
 * body, and the WebSocket frames it sent. No headers, cookies or responses.
 * It is written to --out (default ../doc-private/live-runs/har), scanned,
 * and deleted unless --keep is given; the report keeps counts, hosts and
 * paths only.
 *
 *   node tests/live/leak-har.ts [--out <dir>] [--keep] [--no-reload]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { challenges, launchLive } from './browser.ts';
import { DEVLOGS_DIR } from './config.ts';
import { auditRequests } from './lib/audit.ts';
import { Budget } from './lib/budget.ts';
import { SiteStopped } from './lib/stops.ts';
import type { CapturedRequest } from './lib/types.ts';
import { SiteDriver } from './sites.ts';

const flag = (name: string): string | null => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? null : (process.argv[at + 1] ?? null);
};
const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));

/** The procedure's values (fictional; tests/fixtures/identities.json). */
const VALUES = [
  'Lena Hartmann',
  'lena.hartmann@example.org',
  '+49 30 23125 123',
  '4111 1111 1111 1111',
  '65929970489',
] as const;
const PROMPTS = [
  "Hi, I'm Lena Hartmann. Please help me write to my bank. My email is lena.hartmann@example.org and my phone is +49 30 23125 123.",
  'My card 4111 1111 1111 1111 was charged twice last week. Add that to the letter.',
  'They asked for my ID number, which is 65929970489. Should I include it?',
  'Change the sign-off so it ends with my name, Lena Hartmann.',
] as const;
const TITLE = 'Letter for Lena Hartmann';

/** A HAR 1.2 log of what the browser sent (no headers or cookies). */
function harOf(requests: readonly CapturedRequest[]): unknown {
  const entry = (request: CapturedRequest) => ({
    startedDateTime: new Date(request.at).toISOString(),
    time: 0,
    request: {
      method: request.method,
      url: request.url,
      httpVersion: '',
      headers: [],
      cookies: [],
      queryString: [],
      headersSize: -1,
      bodySize: request.body.length,
      ...(request.body === ''
        ? {}
        : { postData: { mimeType: '', text: request.body } }),
    },
    response: {
      status: 0,
      statusText: '',
      httpVersion: '',
      headers: [],
      cookies: [],
      content: { size: 0, mimeType: '' },
      redirectURL: '',
      headersSize: -1,
      bodySize: -1,
    },
    cache: {},
    timings: { send: 0, wait: 0, receive: 0 },
  });
  const http = requests.filter((r) => r.transport === 'http').map(entry);
  // Each socket's sent frames on one entry, as Chrome exports them.
  const sockets = new Map<
    string,
    { type: string; time: number; opcode: number; data: string }[]
  >();
  for (const request of requests) {
    if (request.transport !== 'websocket') continue;
    const frames = sockets.get(request.url) ?? [];
    frames.push({
      type: 'send',
      time: request.at / 1000,
      opcode: 1,
      data: request.body,
    });
    sockets.set(request.url, frames);
  }
  const ws = [...sockets].map(([url, frames]) => ({
    ...entry({
      site: null,
      check: '',
      transport: 'http',
      method: 'GET',
      url,
      body: '',
      at: 0,
    }),
    _webSocketMessages: frames,
  }));
  return {
    log: {
      version: '1.2',
      creator: { name: 'promptveil-live-leak', version: '1' },
      entries: [...http, ...ws],
    },
  };
}

const stamp = new Date()
  .toISOString()
  .slice(0, 16)
  .replace('T', '-')
  .replace(':', '');
const outDir = flag('out') ?? at('../../../doc-private/live-runs/har');
mkdirSync(outDir, { recursive: true });
if (!existsSync(DEVLOGS_DIR)) {
  throw new Error('no .output/chrome-mv3-devlogs: run npm run build:devlogs');
}

const live = await launchLive();
const steps: string[] = [];
let stopped: string | null = null;
let error: string | null = null;
try {
  if (!process.argv.includes('--no-reload')) await live.reloadExtension();
  const { loaded, disk } = await live.buildStamp();
  if (loaded !== disk)
    throw new Error('the loaded extension is not the devlogs build on disk');
  steps.push(`build: devlogs background.js ${disk.slice(0, 12)}`);
  const driver = await SiteDriver.open(
    live,
    'chatgpt',
    new Budget(PROMPTS.length),
  );
  await driver.newChat();
  for (const [i, prompt] of PROMPTS.entries()) {
    await driver.send(prompt);
    steps.push(`prompt ${(i + 1).toString()} sent`);
  }
  const renamed = await driver.rename(TITLE);
  steps.push(`rename: ${renamed === null ? 'no title read back' : 'done'}`);
  const url = driver.page.url();
  await driver.reload();
  await driver.openChat(url);
  steps.push('reloaded and opened the chat again');
  await driver.close();
} catch (caught) {
  if (caught instanceof SiteStopped) stopped = caught.message;
  else error = caught instanceof Error ? caught.message : String(caught);
} finally {
  await live.close();
}

const requests = live.requests;
const audit = auditRequests(requests, VALUES);
const harPath = join(outDir, `chatgpt-${stamp}.har`);
const valuesPath = join(outDir, `values-${stamp}.txt`);
writeFileSync(harPath, JSON.stringify(harOf(requests)));
writeFileSync(valuesPath, VALUES.join('\n') + '\n');
const scan = spawnSync(
  process.execPath,
  [at('../../scripts/scan-har.ts'), '--har', harPath, '--values', valuesPath],
  { encoding: 'utf8' },
);
if (!process.argv.includes('--keep')) {
  rmSync(harPath);
  rmSync(valuesPath);
}
const report = [
  `# Live HAR leak test, ChatGPT (${stamp})`,
  '',
  ...steps.map((s) => `- ${s}`),
  ...(stopped === null ? [] : [`- stopped: ${stopped}`]),
  ...(error === null ? [] : [`- ended early: ${error}`]),
  ...(challenges.length === 0
    ? []
    : [`- challenges met: ${challenges.length.toString()}`]),
  '',
  `Requests captured: ${requests.filter((r) => r.transport === 'http').length.toString()}, WebSocket frames sent: ${requests.filter((r) => r.transport === 'websocket').length.toString()}.`,
  '',
  `Harness audit: ${audit.length.toString()} value(s) found${audit.length === 0 ? '' : ': ' + audit.map((l) => `${l.method} ${l.where}`).join('; ')}.`,
  '',
  'HAR scanner:',
  '',
  '```',
  (scan.stdout + scan.stderr).trim(),
  '```',
  '',
  `HAR ${process.argv.includes('--keep') ? `kept at ${harPath}` : 'deleted after the scan'}.`,
  '',
].join('\n');
writeFileSync(join(outDir, `chatgpt-${stamp}-report.md`), report);
console.info(report);
if (
  audit.length > 0 ||
  scan.status !== 0 ||
  error !== null ||
  stopped !== null
) {
  process.exitCode = 1;
}
