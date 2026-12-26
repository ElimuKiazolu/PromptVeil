/**
 * Real Chrome on the dedicated profile (owner, P8.6): `npm run live` starts
 * it under automation through a pipe (no debugging port is opened), finds
 * the unpacked extension the owner loaded in live:setup, reloads it from
 * the devlogs build and checks that the loaded build is the one on disk.
 * Every request of every page (iframes and workers included) is captured
 * in memory; page and worker console lines are the dev log.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer, {
  CDPSessionEvent,
  type Browser,
  type CDPSession,
  type Page,
  type Target,
  type WebWorker,
  TargetType,
} from 'puppeteer-core';
import { findChrome } from '../e2e/support/browser.ts';
import { DEVLOGS_DIR, PROFILE_DIR } from './config.ts';
import { SiteStopped, stopReason } from './lib/stops.ts';
import type { CapturedRequest, SiteId } from './lib/types.ts';

export interface LogLine {
  readonly source: 'page' | 'worker';
  readonly text: string;
  readonly at: number;
  readonly check: string;
}

export class LiveLog {
  readonly lines: LogLine[] = [];
  current = '';

  add(source: LogLine['source'], text: string): void {
    // Only the extension's dev log: the sites' own console is not kept.
    if (!text.includes('[PromptVeil]')) return;
    this.lines.push({ source, text, at: Date.now(), check: this.current });
  }

  mark(): number {
    return this.lines.length;
  }

  matching(pattern: RegExp, mark = 0, source?: LogLine['source']): LogLine[] {
    return this.lines
      .slice(mark)
      .filter(
        (line) =>
          (source === undefined || line.source === source) &&
          pattern.test(line.text),
      );
  }

  ofCheck(check: string): string[] {
    return this.lines
      .filter((line) => line.check === check)
      .map((line) => `${line.source} ${line.text}`);
  }
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Hosts whose requests are filed under a site (the rest: site null). */
const SITE_OF_HOST: readonly [RegExp, SiteId][] = [
  [/(^|\.)chatgpt\.com$/, 'chatgpt'],
  [/(^|\.)claude\.ai$/, 'claude'],
  [/(^|\.)google\.com$|(^|\.)gstatic\.com$|(^|\.)googleapis\.com$/, 'gemini'],
];

const siteOf = (url: string): SiteId | null => {
  if (!URL.canParse(url)) return null;
  const host = new URL(url).hostname;
  return SITE_OF_HOST.find(([pattern]) => pattern.test(host))?.[1] ?? null;
};

export interface LiveBrowser {
  readonly browser: Browser;
  readonly log: LiveLog;
  readonly requests: CapturedRequest[];
  readonly extensionId: string;
  /** Opens a tab on `url`, capturing its requests and dev log. */
  open(url: string): Promise<Page>;
  /** Reloads the extension and waits for its new service worker. */
  reloadExtension(): Promise<void>;
  /** The loaded build's background.js hash, and the one on disk. */
  buildStamp(): Promise<{ loaded: string; disk: string }>;
  close(): Promise<void>;
}

/** The ID of the unpacked extension loaded from the devlogs folder. */
export function extensionIdFromProfile(profile = PROFILE_DIR): string {
  for (const file of ['Secure Preferences', 'Preferences']) {
    let text: string;
    try {
      text = readFileSync(join(profile, 'Default', file), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    const prefs = JSON.parse(text) as {
      extensions?: { settings?: Record<string, { path?: string }> };
    };
    for (const [id, entry] of Object.entries(
      prefs.extensions?.settings ?? {},
    )) {
      const path = (entry.path ?? '').replace(/\\/g, '/').toLowerCase();
      if (path.endsWith('.output/chrome-mv3-devlogs')) return id;
    }
  }
  throw new Error(
    'the dedicated profile has no unpacked PromptVeil from .output/chrome-mv3-devlogs: run npm run live:setup and load it',
  );
}

const sha256 = (data: string | Buffer): string =>
  createHash('sha256').update(data).digest('hex');

export async function launchLive(): Promise<LiveBrowser> {
  const extensionId = extensionIdFromProfile();
  let browser: Browser;
  try {
    browser = await puppeteer.launch({
      executablePath: findChrome(),
      headless: false,
      pipe: true,
      defaultViewport: null,
      // Only what the run needs: the profile and a quiet first start.
      ignoreDefaultArgs: true,
      args: [
        `--user-data-dir=${PROFILE_DIR}`,
        '--no-first-run',
        '--no-default-browser-check',
      ],
    });
  } catch (error) {
    throw new Error(
      'Chrome did not start on the dedicated profile (close the live:setup window first)',
      { cause: error },
    );
  }
  const log = new LiveLog();
  const requests: CapturedRequest[] = [];

  const capture = async (session: CDPSession): Promise<void> => {
    session.on(CDPSessionEvent.SessionAttached, (child) => {
      void capture(child).catch(() => undefined);
    });
    session.on('Network.requestWillBeSent', (event) => {
      const { request, requestId } = event;
      const record = (body: string): void => {
        requests.push({
          site: siteOf(request.url),
          check: log.current,
          transport: 'http',
          method: request.method.toUpperCase(),
          url: request.url,
          body,
          at: Date.now(),
        });
      };
      if (request.hasPostData !== true) {
        record('');
        return;
      }
      session
        .send('Network.getRequestPostData', { requestId })
        .then(({ postData }) => {
          record(postData);
        })
        .catch(() => {
          // A body the browser no longer holds: recorded as unreadable.
          record('(body unavailable)');
        });
    });
    session.on('Network.webSocketCreated', () => undefined);
    session.on('Network.webSocketFrameSent', (event) => {
      requests.push({
        site: null,
        check: log.current,
        transport: 'websocket',
        method: 'SEND',
        url: `ws:${event.requestId}`,
        body: event.response.payloadData,
        at: Date.now(),
      });
    });
    await session.send('Network.enable', { maxPostDataSize: 5_000_000 });
    await session.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    });
  };

  const extensionPrefix = `chrome-extension://${extensionId}/`;
  const isServiceWorker = (target: Target): boolean =>
    target.type() === TargetType.SERVICE_WORKER &&
    target.url().startsWith(extensionPrefix);

  const attachWorker = async (target: Target): Promise<WebWorker | null> => {
    const worker = await target.worker();
    worker?.on('console', (message) => {
      log.add('worker', message.text());
    });
    return worker;
  };
  browser.on('targetcreated', (target: Target) => {
    if (isServiceWorker(target)) void attachWorker(target);
  });

  const serviceWorker = async (timeout = 30_000): Promise<WebWorker> => {
    const target = await browser.waitForTarget(isServiceWorker, { timeout });
    const worker = await target.worker();
    if (worker === null) throw new Error('no extension service worker');
    return worker;
  };

  const live: LiveBrowser = {
    browser,
    log,
    requests,
    extensionId,
    async open(url) {
      const page = await browser.newPage();
      page.on('console', (message) => {
        log.add('page', message.text());
      });
      await capture(await page.createCDPSession());
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      return page;
    },
    async reloadExtension() {
      // The service worker sleeps when idle; a site tab wakes it.
      const waker = await live.open('https://claude.ai/new');
      const old = await browser.waitForTarget(isServiceWorker, {
        timeout: 30_000,
      });
      const worker = await old.worker();
      if (worker === null) throw new Error('no extension service worker');
      const fresh = browser.waitForTarget(
        (target) => isServiceWorker(target) && target !== old,
        { timeout: 60_000 },
      );
      // The worker ends with the reload, so the call may not answer.
      void worker
        .evaluate(() => {
          const runtime = Reflect.get(globalThis, 'chrome') as {
            runtime: { reload(): void };
          };
          runtime.runtime.reload();
        })
        .catch(() => undefined);
      await sleep(1_500);
      await waker.close();
      const wake = await live.open('https://claude.ai/new');
      await fresh;
      await wake.close();
    },
    async buildStamp() {
      const page = await live.open('https://claude.ai/new');
      const worker = await serviceWorker();
      const loaded = await worker.evaluate(async () => {
        const runtime = Reflect.get(globalThis, 'chrome') as {
          runtime: { getURL(path: string): string };
        };
        const text = await (
          await fetch(runtime.runtime.getURL('background.js'))
        ).text();
        const digest = await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(text),
        );
        return Array.from(new Uint8Array(digest), (b) =>
          b.toString(16).padStart(2, '0'),
        ).join('');
      });
      await page.close();
      const disk = sha256(readFileSync(join(DEVLOGS_DIR, 'background.js')));
      return { loaded, disk };
    },
    async close() {
      await browser.close();
    },
  };
  return live;
}

/** Throws SiteStopped when the page shows a sign-in, challenge or limit. */
export async function checkStop(page: Page): Promise<void> {
  const text = await page
    .evaluate(() => document.body.innerText.slice(0, 20_000))
    .catch(() => '');
  const reason = stopReason(page.url(), text);
  if (reason !== null) throw new SiteStopped(reason);
}

/** Polls `probe` (checking for stop pages) until it gives a value. */
export async function waitFor<T>(
  page: Page,
  probe: () =>
    T | null | undefined | false | Promise<T | null | undefined | false>,
  timeout: number,
  what: string,
): Promise<T> {
  const end = Date.now() + timeout;
  let stopCheck = 0;
  for (;;) {
    const value = await probe();
    if (value !== null && value !== undefined && value !== false) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    if (Date.now() - stopCheck > 3_000) {
      stopCheck = Date.now();
      await checkStop(page);
    }
    await sleep(250);
  }
}

/** Titles of PromptVeil notices on the page (closed shadow root: a11y tree). */
export async function noticeTitles(page: Page): Promise<string[]> {
  const tree = await page.accessibility.snapshot({ interestingOnly: false });
  const titles: string[] = [];
  const known =
    /^(?:Not saved|Message not sent|This edit wasn't saved|Personal data in this card|Chat name not saved)/;
  const walk = (node: typeof tree): void => {
    if (node === null) return;
    if (node.role === 'region' && known.test(node.name ?? '')) {
      titles.push(node.name ?? '');
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return titles;
}

/** A screenshot of the conversation area only (owner: never the sidebar). */
export async function conversationShot(
  page: Page,
  file: `${string}.png`,
): Promise<boolean> {
  const area = await page.$('main');
  if (area === null) return false;
  await area.screenshot({ path: file });
  return true;
}
