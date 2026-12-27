/**
 * Page compatibility of the request net (P8.1 fix): a page whose start-up
 * code redefines the network functions with Object.defineProperty, inside
 * a try/catch whose handler it defines only later (as Gemini's boot module
 * does), must load, and the net must still block every transport. Runs on
 * both site copies; the values are fictional.
 */
import type { Page } from 'puppeteer-core';
import {
  CHATGPT,
  CLAUDE,
  GEMINI,
  type Harness,
  type SiteProfile,
} from '../support/browser.ts';
import { REDEFINE_QUERY } from '../support/redefine-boot.ts';
import { OTHER_HOST } from '../support/site.ts';
import { generated, real } from '../support/values.ts';
import { assert, carries, withTabs, type Check } from './common.ts';

type Transport = 'fetch' | 'xhr' | 'websocket' | 'beacon';
const TRANSPORTS: readonly Transport[] = [
  'fetch',
  'xhr',
  'websocket',
  'beacon',
];

/** What the dev diagnostic must report for the boot script's changes. */
const REDEFINED: readonly RegExp[] = [
  / net\.redefined property=fetch by=defineProperty reaches=yes$/,
  / net\.redefined property=xhr-send by=defineProperty reaches=yes$/,
  / net\.redefined property=websocket-send by=defineProperty reaches=yes$/,
  / net\.redefined property=beacon by=defineProperty reaches=yes$/,
  / net\.redefined property=xhr-open by=assignment reaches=yes$/,
];

/**
 * Sends `body` to the other site through each transport from the page,
 * through the functions as the page redefined them.
 */
async function sendFromPage(page: Page, body: string): Promise<void> {
  await page.evaluate(
    async (url: string, wsUrl: string, text: string) => {
      try {
        await fetch(url, { method: 'POST', body: text });
      } catch {
        // Blocked, or no CORS answer: the server's record decides.
      }
      await new Promise<void>((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', url);
        xhr.onloadend = () => {
          resolve();
        };
        xhr.send(text);
      });
      const socket = new WebSocket(wsUrl);
      try {
        // Blocked: dropped without an error. Not blocked: the socket is not
        // open yet, so the browser throws.
        socket.send(text);
      } catch {
        // Reached the browser's own send; the net's log decides.
      }
      socket.close();
      navigator.sendBeacon(url, text);
    },
    `https://${OTHER_HOST}/e2e/redefined`,
    `wss://${OTHER_HOST}/e2e/socket`,
    body,
  );
  // Beacons go out after the call returns.
  await new Promise((resolve) => setTimeout(resolve, 1_000));
}

async function checkSite(h: Harness, profile: SiteProfile): Promise<string> {
  return withTabs(async (track) => {
    const label = profile.host;
    const phone = real(generated.ukMobile(`redefines ${label}`));
    const email = real(generated.email(`redefines ${label}`));
    const mark = h.logs.mark();
    const tab = track(
      await h.openTab(`${profile.newChatPath}?${REDEFINE_QUERY}`, profile),
    );
    const boot = await tab.page.evaluate(() => ({
      booted: document.documentElement.getAttribute('data-e2e-booted'),
      error: document.documentElement.getAttribute('data-e2e-boot-error'),
    }));
    assert(
      boot.booted === 'true' && boot.error === null,
      `the page's start-up code failed (${boot.error ?? 'did not run'})`,
    );
    for (const line of REDEFINED) {
      await h.logs.waitFor(line, mark, 10_000, 'page');
    }

    const sent = await tab.send(`Call ${phone} or email ${email} today.`);
    assert(
      !carries(sent.received, phone) && !carries(sent.received, email),
      'a real value went out in the message',
    );
    await h.logs.waitFor(/ net\.synced/, mark, 10_000, 'page');

    const before = h.site.requests.length;
    const blockedMark = h.logs.mark();
    await sendFromPage(tab.page, `{"note":"call ${phone} soon"}`);
    for (const transport of TRANSPORTS) {
      await h.logs.waitFor(
        new RegExp(
          ` net\\.blocked tier=2 category=other transport=${transport} cause=masked$`,
        ),
        blockedMark,
        5_000,
        'page',
      );
    }
    const reached = h.site.requests
      .slice(before)
      .filter((r) => carries(r.url + r.body, phone));
    assert(reached.length === 0, 'the masked value reached the other site');

    // The redefined functions still work: clean requests arrive.
    const clean = h.site.requests.length;
    await sendFromPage(tab.page, '{"note":"see you soon"}');
    const arrived = h.site.requests
      .slice(clean)
      .filter((r) => r.host === OTHER_HOST && r.method === 'POST').length;
    assert(
      arrived >= 3,
      `${arrived.toString()} of 3 clean fetch, XHR and beacon requests arrived`,
    );
    return `${label}: booted, 5 redefinitions reported, 4 transports blocked, clean requests sent`;
  });
}

export const compatChecks: readonly Check[] = [
  {
    id: 'net-page-redefines',
    title:
      'a page that redefines fetch, XHR, WebSocket and sendBeacon at start-up (as Gemini does) loads, the net still blocks every transport, and net.redefined reports it (ChatGPT, claude.ai and Gemini copies)',
    phase: 'P8.1',
    run: async (h) => {
      const notes: string[] = [];
      for (const profile of [CHATGPT, CLAUDE, GEMINI]) {
        notes.push(await checkSite(h, profile));
      }
      return notes.join('; ');
    },
  },
];
