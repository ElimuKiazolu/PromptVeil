/**
 * The web dashboard (P16) on a local copy of the project website (the real
 * docs/ files on elimukiazolu.github.io, served by the harness):
 * - after masked sends, it shows each site's protection, the log's counts
 *   and the settings overview, and neither the page nor any answer it got
 *   holds a real value or a stand-in;
 * - it cannot change anything: requests outside the schema are refused,
 *   settings stay as they were, another page on the same origin is
 *   refused, and a page on another origin cannot reach the extension;
 * - a paused site shows as paused; "Open PromptVeil settings" opens the
 *   options page;
 * - without the extension (or with another ID) it says PromptVeil was not
 *   found.
 * Every value is fictional.
 */
import type { Page } from 'puppeteer-core';
import { sleep, waitFor, type Harness } from '../support/browser.ts';
import { DASHBOARD_HOST, DASHBOARD_PROBE_PATH } from '../support/site.ts';
import { generated, real } from '../support/values.ts';
import { assert, carries, withTabs, type Check } from './common.ts';
import { setStored, stored } from './p10.ts';

const DASHBOARD = `https://${DASHBOARD_HOST}/PromptVeil/dashboard.html`;

export async function openDashboard(h: Harness, query: string): Promise<Page> {
  const page = await h.browser.newPage();
  await page.goto(`${DASHBOARD}${query}`, { waitUntil: 'load' });
  return page;
}

/** What the page's own script would get for a request (as sent). */
export function askFrom(
  page: Page,
  id: string,
  message: unknown,
): Promise<unknown> {
  return page.evaluate(
    (extensionId, body) =>
      new Promise((resolve) => {
        const runtime = Reflect.get(
          Reflect.get(globalThis, 'chrome') ?? {},
          'runtime',
        ) as
          | {
              sendMessage?: (
                id: string,
                message: unknown,
                callback: (response: unknown) => void,
              ) => void;
              lastError?: unknown;
            }
          | undefined;
        if (typeof runtime?.sendMessage !== 'function') {
          resolve('no-runtime');
          return;
        }
        runtime.sendMessage(extensionId, body, (response) => {
          resolve(runtime.lastError === undefined ? response : 'no-extension');
        });
      }),
    id,
    message,
  );
}

/** The settings a page could try to weaken, as stored. */
const KEYS = [
  'enabled',
  'pausedUntil',
  'sites',
  'sitePausedUntil',
  'mode',
  'typePolicies',
];
const snapshot = async (h: Harness): Promise<string> =>
  JSON.stringify(await Promise.all(KEYS.map((key) => stored(h, key))));

const shown = (page: Page): Promise<boolean> =>
  page.$eval('#content', (el) => !el.hasAttribute('hidden'));
const pageText = (page: Page): Promise<string> =>
  page.evaluate(() => document.body.innerText);

export const dashboardChecks: readonly Check[] = [
  {
    id: 'dashboard-summary',
    title:
      'web dashboard shows protection, log counts and settings; no real value or stand-in reaches the page',
    phase: 'P16',
    run: (h) =>
      withTabs(async (track) => {
        const values = [
          real('Orla Fenwick'),
          real(generated.email('dashboard')),
          real(generated.ukMobile('dashboard')),
        ];
        const tab = track(await h.openTab());
        const sent = await tab.send(
          `Please write to ${values[0] ?? ''} at ${values[1] ?? ''} or call ${values[2] ?? ''} about Friday.`,
          { newChat: true },
        );
        for (const value of values) {
          assert(!carries(sent.received, value), 'a value was not masked');
        }
        // The stand-ins the site received (the prompt's masked parts).
        const standIns = [
          /write to (.+?) at /u.exec(sent.received)?.[1],
          / at (\S+@\S+) or /u.exec(sent.received)?.[1],
          / call (.+?) about /u.exec(sent.received)?.[1],
        ].filter((s): s is string => s !== undefined);
        assert(standIns.length === 3, 'stand-ins not found in the message');
        const page = track(await openDashboard(h, `?id=${h.extensionId()}`));
        await waitFor(() => shown(page), 10_000, 'the dashboard content');
        await waitFor(
          async () => (await page.$$('#tiles .tile')).length === 5,
          10_000,
          'the log tiles',
        );
        const text = await pageText(page);
        assert(
          /ChatGPT\s*Protected/u.test(text),
          'ChatGPT not shown as protected',
        );
        assert(
          /Claude\s*Protected/u.test(text),
          'Claude not shown as protected',
        );
        const masked = await page.$eval(
          '#tiles .tile .value',
          (el) => el.textContent,
        );
        assert(Number(masked) >= 3, `masked tile shows ${masked}`);
        assert(text.includes('Email addresses'), 'no type breakdown');
        assert(text.includes('Mask automatically'), 'no settings overview');
        const answers = JSON.stringify(
          await Promise.all(
            ['status', 'log-summary', 'settings'].map((type) =>
              askFrom(page, h.extensionId(), { v: 1, type }),
            ),
          ),
        );
        for (const secret of [...values, ...standIns]) {
          assert(!carries(text, secret), 'the page shows a value or stand-in');
          assert(
            !carries(answers, secret),
            'an answer holds a value or stand-in',
          );
        }
        return `masked ${masked}`;
      }),
  },
  {
    id: 'dashboard-read-only',
    title:
      'web dashboard cannot change anything: off-schema requests refused, settings unchanged, other pages and origins refused',
    phase: 'P16',
    run: (h) =>
      withTabs(async (track) => {
        const before = await snapshot(h);
        const page = track(await openDashboard(h, `?id=${h.extensionId()}`));
        await waitFor(() => shown(page), 10_000, 'the dashboard content');
        const id = h.extensionId();
        for (const message of [
          { v: 1, type: 'settings.set', enabled: false },
          { v: 1, type: 'status', enabled: false },
          { type: 'status' },
          { v: 1, type: 'vault.load' },
          { v: 1, type: 'admin.deleteAll' },
          'status',
        ]) {
          const answer = await askFrom(page, id, message);
          assert(
            JSON.stringify(answer) ===
              JSON.stringify({ v: 1, ok: false, error: 'bad-request' }),
            `${JSON.stringify(message)} answered ${JSON.stringify(answer)}`,
          );
        }
        await sleep(300);
        assert((await snapshot(h)) === before, 'settings changed');
        // Another page on the same origin: refused before anything is read.
        const probe = track(await h.browser.newPage());
        await probe.goto(`https://${DASHBOARD_HOST}${DASHBOARD_PROBE_PATH}`, {
          waitUntil: 'load',
        });
        const fromProbe = await askFrom(probe, id, { v: 1, type: 'status' });
        assert(
          JSON.stringify(fromProbe) ===
            JSON.stringify({ v: 1, ok: false, error: 'forbidden' }),
          `probe page answered ${JSON.stringify(fromProbe)}`,
        );
        // Another origin cannot message the extension at all.
        const other = track(await h.openOtherSite());
        const fromOther = await askFrom(other, id, { v: 1, type: 'status' });
        assert(
          fromOther === 'no-runtime',
          `other origin got ${JSON.stringify(fromOther)}`,
        );
        return undefined;
      }),
  },
  {
    id: 'dashboard-paused-and-options',
    title:
      'web dashboard shows a paused site as paused; its button opens the options page',
    phase: 'P16',
    run: (h) =>
      withTabs(async (track) => {
        const paused = (await stored(h, 'sitePausedUntil')) ?? {};
        await setStored(h, {
          sitePausedUntil: { claude: Date.now() + 10 * 60_000 },
        });
        try {
          const page = track(await openDashboard(h, `?id=${h.extensionId()}`));
          await waitFor(() => shown(page), 10_000, 'the dashboard content');
          const text = await pageText(page);
          assert(/Claude\s*Paused/u.test(text), 'Claude not shown as paused');
          assert(/ChatGPT\s*Protected/u.test(text), 'ChatGPT not protected');
          const options = `chrome-extension://${h.extensionId()}/options.html`;
          const opened = h.browser.waitForTarget(
            (target) => target.url().startsWith(options),
            { timeout: 10_000 },
          );
          await page.click('#open-options');
          const target = await opened;
          const optionsPage = await target.page();
          if (optionsPage !== null) track(optionsPage);
        } finally {
          await setStored(h, { sitePausedUntil: paused });
        }
        return undefined;
      }),
  },
  {
    id: 'dashboard-missing',
    title:
      'web dashboard says PromptVeil was not found when the extension does not answer',
    phase: 'P16',
    run: (h) =>
      withTabs(async (track) => {
        // An ID with no extension behind it, then the store IDs (not
        // installed here).
        const page = track(await openDashboard(h, `?id=${'a'.repeat(32)}`));
        await waitFor(
          async () =>
            (await pageText(page)).includes('PromptVeil was not found'),
          15_000,
          'the not-found state',
        );
        assert(!(await shown(page)), 'content shown without the extension');
        return undefined;
      }),
  },
];
