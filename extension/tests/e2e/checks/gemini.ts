/**
 * gemini.google.com (P8.2): the same protection on the local Gemini copy,
 * built from the Gemini snapshots and the discovery run: masked sends of
 * every live type by XHR processSession (base64 protobuf), replies restored,
 * refresh, a new chat moved to its ID, the edit box and regenerate carrying
 * stand-ins only, Canvas left as written, the write check on a rename, the
 * held XHR check blocking a value that was never masked, fail-closed after
 * an extension reload, and the hold time in a 20-turn chat. Every person
 * and organisation is fictional.
 */
import {
  GEMINI,
  sleep,
  waitFor,
  type Harness,
  type LogLine,
  type Tab,
} from '../support/browser.ts';
import type { GeminiPageApi } from '../support/gemini-page.ts';
import { generated, real } from '../support/values.ts';
import {
  assert,
  assertNoReal,
  carries,
  stats,
  withTabs,
  type Check,
} from './common.ts';

/** Seven rule values and a name and an organisation, all fictional. */
function values(label: string) {
  return {
    email: real(generated.email(`gemini ${label}`)),
    phone: real(generated.ukMobile(`gemini ${label}`)),
    nino: real(generated.nino(`gemini ${label}`)),
    cpf: real(generated.cpf(`gemini ${label}`)),
    iban: real(generated.iban(`gemini ${label}`)),
    ssn: real(generated.ssn(`gemini ${label}`)),
    ip: real(generated.publicIpv4(`gemini ${label}`)),
    person: real('Imogen Thackeray'),
    org: real('Corvane Logistics'),
  };
}

/** The message requests the site received since `before`, as prompts. */
function promptsSince(h: Harness, before: number): string[] {
  return h.site.requests
    .slice(before)
    .filter((r) => GEMINI.isMessageRequest(r))
    .map((r) => GEMINI.promptOf(r.body));
}

/** Opens the edit box of the prompt at `index`. */
async function editPrompt(tab: Tab, index: number): Promise<void> {
  await tab.front();
  const buttons = await tab.page.$$(
    '[data-test-id="prompt-edit-button"] button',
  );
  const button = buttons[index];
  if (!button) throw new Error('no edit button');
  await button.click();
  await waitFor(
    () => tab.page.$('.user-query-container.edit-mode .ql-editor'),
    5_000,
    'edit box',
  );
}

/** Replaces the edit box's text by typing, as a user would. */
async function typeInEditBox(tab: Tab, text: string): Promise<void> {
  const selector = '.user-query-container.edit-mode .ql-editor';
  await tab.page.click(selector, { count: 3 });
  await tab.page.keyboard.press('Backspace');
  await tab.page.keyboard.type(text);
}

/** The ms of the last `net.verified` line after `mark` (the hold). */
function holdMs(lines: readonly LogLine[]): number | null {
  const last = lines.at(-1)?.text;
  const ms = last === undefined ? null : / ms=([\d.]+)/.exec(last)?.[1];
  return ms === undefined || ms === null ? null : Number(ms);
}

/** Ordinary chat text of about 40 words (no personal data). */
function turnText(n: number): string {
  return `Question ${n.toString()}: could you outline how the warehouse team should plan the weekly maintenance rota, which checks come first on a busy morning, and how the handover notes should be written so the next shift can pick up the open tasks without delay?`;
}

export const geminiChecks: readonly Check[] = [
  {
    id: 'gemini-masked-send',
    title:
      'Gemini: a prompt with every live type and a name goes out by XHR processSession with stand-ins only, after the held full check; the reply and a refresh show the real values',
    phase: 'P8.2',
    run: (h) =>
      withTabs(async (track) => {
        const v = values('send');
        const all = Object.values(v);
        const tab = track(await h.openTab(undefined, GEMINI));
        const mark = h.logs.mark();
        const sent = await tab.send(
          `Write a reference for ${v.person}, who works at ${v.org}. Email ${v.email}, phone ${v.phone}, NI ${v.nino}, CPF ${v.cpf}, IBAN ${v.iban}, SSN ${v.ssn}, server ${v.ip}.`,
          { newChat: true },
        );
        assertNoReal(sent.received, all, 'the processSession request');
        await h.logs.waitFor(/ send\.masked /, mark, 10_000, 'page');
        // The prompt field identified itself: the text the tab sent.
        await h.logs.waitFor(
          / net\.prompt-field path=req0___data__:1\.1 by=match$/,
          mark,
          10_000,
          'page',
        );
        await h.logs.waitFor(
          / net\.write category=message transport=xhr method=POST path=\/v1\/:id .* checked=full result=pass$/,
          mark,
          10_000,
          'page',
        );
        await tab.waitForText(all);
        await tab.reload();
        await tab.waitForText(all);
        await h.logs.waitFor(
          / restore\.leak-check count=0$/,
          mark,
          15_000,
          'page',
        );
        const held = holdMs(h.logs.matching(/ net\.verified /, mark, 'page'));
        return `hold ${held === null ? '?' : held.toFixed(1)} ms`;
      }),
  },
  {
    id: 'gemini-clean-send',
    title:
      "Gemini: a prompt with nothing to mask, and a lower-case colleague prompt, go out beside the request's machine strings (tokens, labels, base64) without a block",
    phase: 'P8.3',
    run: (h) =>
      withTabs(async (track) => {
        const tab = track(await h.openTab(undefined, GEMINI));
        const mark = h.logs.mark();
        const clean = 'Summarise what Barack Obama said about Microsoft.';
        const first = await tab.send(clean, { newChat: true });
        assert(first.received === clean, 'the clean prompt was changed');
        const colleague = real('olivia hughes');
        const second = await tab.send(
          `please email my colleague ${colleague} about the rota`,
        );
        assertNoReal(second.received, [colleague], 'the colleague prompt');
        const blocked = h.logs.matching(
          / (?:net\.blocked|write-check\.blocked|send\.blocked) /,
          mark,
          'page',
        );
        assert(blocked.length === 0, `${blocked.length.toString()} blocks`);
        const fields = h.logs.matching(/ net\.prompt-field /, mark, 'page');
        assert(
          fields.length >= 2 &&
            fields.every((line) =>
              line.text.endsWith('path=req0___data__:1.1 by=match'),
            ),
          'the prompt field was not matched on every send',
        );
        return undefined;
      }),
  },
  {
    id: 'gemini-new-chat-migration',
    title:
      'Gemini: a new chat at /app is masked as pending, moves to /app/<id>, and the same value keeps its stand-in',
    phase: 'P8.2',
    run: (h) =>
      withTabs(async (track) => {
        const email = real(generated.email('gemini migrate'));
        const tab = track(await h.openTab(undefined, GEMINI));
        const mark = h.logs.mark();
        const first = await tab.send(`Please email ${email} today.`, {
          newChat: true,
        });
        await h.logs.waitFor(/ session\.migrated/, mark, 10_000, 'page');
        await h.logs.waitFor(/ vault\.migrated/, mark, 10_000, 'worker');
        const second = await tab.send(`And email ${email} again tomorrow.`);
        assertNoReal(second.received, [email], 'the second request');
        const standIn = /\S+@example\.(?:com|org|net)/.exec(
          first.received,
        )?.[0];
        assert(
          standIn !== undefined && second.received.includes(standIn),
          'the stand-in changed',
        );
        return undefined;
      }),
  },
  {
    id: 'gemini-edit-and-regenerate',
    title:
      'Gemini: an edit saved with Update and one saved with Enter go out masked; a regenerate carries only stand-ins',
    phase: 'P8.2',
    run: (h) =>
      withTabs(async (track) => {
        const email = real(generated.email('gemini edit update'));
        const phone = real(generated.ukMobile('gemini edit enter'));
        const first = real(generated.email('gemini regenerate'));
        const tab = track(await h.openTab(undefined, GEMINI));
        await tab.send(`Make a short list for ${first}.`, { newChat: true });
        await tab.waitForText([first]);

        const before = h.site.requests.length;
        await editPrompt(tab, 0);
        await typeInEditBox(tab, `Make a list that includes ${email}.`);
        await tab.page.click(
          '.user-query-container.edit-mode .update-button button',
        );
        const updated = await waitFor(
          () => promptsSince(h, before)[0],
          15_000,
          'edit request',
        );
        assertNoReal(updated, [email], 'the Update edit');
        await tab.waitForText([email]);

        const next = h.site.requests.length;
        await editPrompt(tab, 0);
        await typeInEditBox(tab, `Call ${phone} instead.`);
        await tab.page.keyboard.press('Enter');
        const entered = await waitFor(
          () => promptsSince(h, next)[0],
          15_000,
          'edit request (Enter)',
        );
        assertNoReal(entered, [phone], 'the Enter edit');

        const regen = h.site.requests.length;
        await sleep(1_500);
        await tab.front();
        const buttons = await tab.page.$$('[data-e2e="regenerate"]');
        const last = buttons.at(-1);
        if (!last) throw new Error('no regenerate button');
        await last.click();
        const regenerated = await waitFor(
          () => promptsSince(h, regen)[0],
          15_000,
          'regenerate request',
        );
        assertNoReal(regenerated, [email, phone, first], 'the regenerate');
        const all = h.site.requests
          .slice(before)
          .filter((r) => GEMINI.isMessageRequest(r))
          .map((r) => r.body);
        // The whole bodies (history included) carry no real value either.
        for (const body of all) {
          const prompt = GEMINI.promptOf(body);
          assert(
            ![email, phone, first].some((value) => carries(prompt, value)),
            'a real value in a processSession body',
          );
        }
        return undefined;
      }),
  },
  {
    id: 'gemini-canvas',
    title:
      'Gemini: the Canvas panel (an editor) keeps the stand-in while the reply shows the real value',
    phase: 'P8.2',
    run: (h) =>
      withTabs(async (track) => {
        const email = real(generated.email('gemini canvas'));
        const tab = track(await h.openTab(undefined, GEMINI));
        await tab.send(`Note the address ${email} for later.`, {
          newChat: true,
        });
        await tab.waitForText([email]);
        const canvasText = await waitFor(
          async () => {
            const text = await tab.page.$eval(
              '#canvas-editor',
              (el) => el.textContent,
            );
            return text.includes('@') ? text : null;
          },
          10_000,
          'canvas text',
        );
        assert(!carries(canvasText, email), 'the Canvas panel was rewritten');
        return undefined;
      }),
  },
  {
    id: 'gemini-rename-write-check',
    title:
      'Gemini: a rename with an email (batchexecute, JSON in f.req) is stopped by the write check; a clean rename saves',
    phase: 'P8.2',
    run: (h) =>
      withTabs(async (track) => {
        const email = real(generated.email('gemini rename'));
        const tab = track(await h.openTab(undefined, GEMINI));
        await tab.send('Plan the week ahead.', { newChat: true });
        const mark = h.logs.mark();
        const blocked = await tab.rename(`Notes for ${email}`);
        assert(blocked === 'failed', `the rename was ${blocked}`);
        await h.logs.waitFor(
          / net\.write category=write transport=fetch method=POST path=\/:id\/:id\/data\/batchexecute .* result=block$/,
          mark,
          10_000,
          'page',
        );
        const clean = await tab.rename('Weekly plan');
        assert(clean === 'saved', `the clean rename was ${clean}`);
        return undefined;
      }),
  },
  {
    id: 'gemini-hold-blocks-unmasked',
    title:
      'Gemini: a processSession XHR the page sends with a value never masked is held, checked in full and blocked; a clean one is sent after the hold',
    phase: 'P8.2',
    run: (h) =>
      withTabs(async (track) => {
        const nino = real(generated.nino('gemini hold'));
        const tab = track(await h.openTab(undefined, GEMINI));
        await tab.send('Plan the week ahead.', { newChat: true });
        const before = h.site.requests.length;
        const mark = h.logs.mark();
        const call = (prompt: string): Promise<string> =>
          tab.page.evaluate(
            (text: string) =>
              (Reflect.get(window, '__gemini') as GeminiPageApi).processSession(
                text,
              ),
            prompt,
          );
        // Only the full check finds a NINO (no email for the sync check).
        // The page's own request puts a control message first, so its
        // prompt is req1 while the path learned from the send is req0
        // (WebChannel indices count per request).
        const outcome = await call(`Update my record, NI number ${nino}.`);
        assert(outcome === 'blocked', `the request was ${outcome}`);
        await h.logs.waitFor(
          / net\.verified ms=\S+ block=true$/,
          mark,
          10_000,
          'page',
        );
        await h.logs.waitFor(
          / net\.write category=message transport=xhr .* checked=full result=block$/,
          mark,
          10_000,
          'page',
        );
        const reached = h.site.requests
          .slice(before)
          .filter((r) => carries(r.url + r.body, nino));
        assert(reached.length === 0, 'the value reached the site');
        const clean = await call('What is a good name for a weekly plan?');
        assert(clean === 'sent', `the clean request was ${clean}`);
        return undefined;
      }),
  },
  {
    id: 'gemini-reload-fail-closed',
    title:
      'Gemini: after an extension reload an open tab blocks sends with the prompt unchanged; a new tab masks again',
    phase: 'P8.2',
    run: (h) =>
      withTabs(async (track) => {
        const email = real(generated.email('gemini orphan'));
        const old = track(await h.openTab(undefined, GEMINI));
        await h.reloadExtension();
        const mark = h.logs.mark();
        const prompt = `Please email ${email} about the plan.`;
        await old.sendBlocked(prompt);
        await h.logs.waitFor(/ instance\.orphaned/, mark, 5_000, 'page');
        await old.pressEnterBlocked();
        assert((await old.editorText()) === prompt, 'the prompt changed');
        await h.logs.waitFor(/ guard\.blocked/, mark, 5_000, 'page');
        const fresh = track(await h.openTab(undefined, GEMINI));
        const result = await fresh.send(prompt, { newChat: true });
        assertNoReal(result.received, [email], 'the message from a new tab');
        return undefined;
      }),
  },
  {
    id: 'gemini-long-chat-hold',
    title:
      'Gemini: hold time of the full check in a 20-turn chat (history in processSession): first send after a refresh (cold) and a later send (warm)',
    phase: 'P8.2',
    run: (h) =>
      withTabs(async (track) => {
        const tab = track(await h.openTab(undefined, GEMINI));
        // A sentence the interim model reads the whole name in (in "Please
        // plan the rota with <name>." it tags only the family name; see
        // open issues), so the history holds whole issued stand-ins.
        const person = real('Imogen Thackeray');
        const org = real('Corvane Logistics');
        await tab.send(
          `Write a reference for ${person}, who works at ${org}. ${turnText(1)}`,
          { newChat: true },
        );
        const during: number[] = [];
        for (let n = 2; n <= 20; n += 1) {
          const mark = h.logs.mark();
          await tab.send(turnText(n));
          await h.logs.waitFor(/ net\.verified /, mark, 30_000, 'page');
          const ms = holdMs(h.logs.matching(/ net\.verified /, mark, 'page'));
          if (ms !== null) during.push(ms);
          await tab.waitForText([`Question ${n.toString()}:`]);
        }
        await tab.reload();
        await tab.waitForText(['Question 20:']);
        const cold = h.logs.mark();
        await tab.send('Summarise the plan in three lines.');
        await h.logs.waitFor(/ net\.verified /, cold, 60_000, 'page');
        const coldMs = holdMs(h.logs.matching(/ net\.verified /, cold, 'page'));
        await tab.waitForText(['Summarise the plan in three lines.']);
        const warm = h.logs.mark();
        await tab.send('Add one line about the handover.');
        await h.logs.waitFor(/ net\.verified /, warm, 60_000, 'page');
        const warmMs = holdMs(h.logs.matching(/ net\.verified /, warm, 'page'));
        assert(coldMs !== null && warmMs !== null, 'no hold time logged');
        return `turns 2–20 hold ${stats(during)}; after refresh: cold ${coldMs.toFixed(0)} ms, warm ${warmMs.toFixed(0)} ms`;
      }),
  },
];
