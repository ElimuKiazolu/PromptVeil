/**
 * gemini.google.com (P8.2, rebuilt in P8.5 on the owner's capture of 26 Dec
 * 2026): the same protection on the local Gemini copy: masked sends of
 * every live type by XHR executeGraphqlStream (the prompt at
 * variablesJson → input.request.query.text), replies restored,
 * refresh, a new chat moved to its ID, the edit box and regenerate carrying
 * stand-ins only, Canvas left as written, the write check on a rename, the
 * held XHR check blocking a value that was never masked, fail-closed after
 * an extension reload, the hold time in a 20-turn chat, the path's other
 * traffic (tier 2, silent, no value logged), masked renames, restored
 * sidebar titles and silent background writes with draft values. Every
 * person and organisation is fictional.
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
import type { PageApi } from '../support/page.ts';
import { generated, real } from '../support/values.ts';
import {
  assert,
  assertNoReal,
  carries,
  stats,
  unescapeBody,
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

/** The edit form's textarea (the redesigned page, 27 Dec 2026). */
const EDIT_BOX = '[data-testid="user-turn-edit-form"] textarea';
/** The edit form's Update button. */
const EDIT_UPDATE = '[data-testid="user-turn-edit-submit"]';

/** Opens the edit box of the prompt at `index`. */
async function editPrompt(tab: Tab, index: number): Promise<void> {
  await tab.front();
  const buttons = await tab.page.$$('[data-testid="user-turn-edit-button"]');
  const button = buttons[index];
  if (!button) throw new Error('no edit button');
  await button.click();
  await waitFor(() => tab.page.$(EDIT_BOX), 5_000, 'edit box');
}

/** Replaces the edit box's text by typing, as a user would. */
async function typeInEditBox(tab: Tab, text: string): Promise<void> {
  await tab.page.focus(EDIT_BOX);
  await tab.page.$eval(EDIT_BOX, (box) => {
    if (box instanceof HTMLTextAreaElement) box.select();
  });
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

interface GeminiRow {
  /** The title as shown (the bdi). */
  readonly text: string;
  /** The menu button's label. */
  readonly label: string;
  /** What the site reads back: the link and its conversation ID. */
  readonly href: string | null;
  readonly key: string | null;
}

/** The Recent chats row of chat `id` as the page shows it, or null. */
function geminiRow(tab: Tab, id: string): Promise<GeminiRow | null> {
  return tab.page.evaluate((chat: string): GeminiRow | null => {
    const link = document.querySelector(
      `bard-sidenav a[data-conversation-id="c_${chat}"]`,
    );
    const row = link?.closest('div[data-test-id="conversation"]');
    if (!link || !row) return null;
    return {
      text:
        row.querySelector('span[data-test-id="conversation-title"] > bdi')
          ?.textContent ?? '',
      label:
        row
          .querySelector('button[data-test-id="actions-menu-button"]')
          ?.getAttribute('aria-label') ?? '',
      href: link.getAttribute('href'),
      key: link.getAttribute('data-conversation-id'),
    };
  }, id);
}

export const geminiChecks: readonly Check[] = [
  {
    id: 'gemini-masked-send',
    title:
      'Gemini: a prompt with every live type and a name goes out by XHR executeGraphqlStream with stand-ins only, after the held full check of its query text; the reply and a refresh show the real values',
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
        assertNoReal(sent.received, all, 'the executeGraphqlStream request');
        await h.logs.waitFor(/ send\.masked /, mark, 10_000, 'page');
        // The prompt field identified itself: the text the tab sent.
        await h.logs.waitFor(
          / net\.prompt-field path=req\d+___data__:j\.start\.variablesJson\.input\.request\.query\.text by=match$/,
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
              /path=req\d+___data__:j\.start\.variablesJson\.input\.request\.query\.text by=match$/.test(
                line.text,
              ),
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
        await tab.page.click(EDIT_UPDATE);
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
        const buttons = await tab.page.$$(
          '[data-testid="response-regenerate-button"]',
        );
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
        // The whole bodies carry no real value either.
        for (const body of all) {
          assert(
            ![email, phone, first].some((value) => carries(body, value)),
            'a real value in a send body',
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
    id: 'gemini-rename-masked',
    title:
      'Gemini: a rename with personal data (POST executeQuery {querySignature, variables: {conversationId, title}}) is masked, not blocked: the site saves the stand-in title and the sidebar shows the real one; GET executeQuery reads pass untouched; a rename body of another shape is blocked',
    phase: 'P8.5',
    run: (h) =>
      withTabs(async (track) => {
        const email = real(generated.email('gemini rename'));
        const tab = track(await h.openTab(undefined, GEMINI));
        await tab.send('Plan the week ahead.', { newChat: true });
        const id = tab.conversationId();
        assert(id !== null, 'no conversation ID');
        const before = h.site.requests.length;
        const mark = h.logs.mark();
        const outcome = await tab.rename(`Notes for ${email}`);
        assert(outcome === 'saved', `the rename was ${outcome}`);
        const stored = h.site.titles.get(id)?.title ?? '';
        assert(
          stored.startsWith('Notes for ') && !carries(stored, email),
          'the site did not save a stand-in title',
        );
        const standIn = stored.slice('Notes for '.length);
        await waitFor(
          async () => {
            const row = await geminiRow(tab, id);
            return (
              row !== null &&
              [row.text, row.label].every(
                (value) => value.includes(email) && !value.includes(standIn),
              )
            );
          },
          15_000,
          'the renamed row restored',
        );
        await h.logs.waitFor(/ rename\.masked count=1$/, mark, 10_000, 'page');
        await h.logs.waitFor(
          / net\.write category=write transport=fetch method=POST path=\/:id\/:id\/graphql\/schemas\/:id\/:id .* result=masked$/,
          mark,
          10_000,
          'page',
        );
        for (const request of h.site.requests.slice(before)) {
          assert(
            !carries(unescapeBody(request.body), email),
            'a real value reached the site',
          );
        }
        // The sidebar's reads are GETs: never written, never logged.
        const reads = h.site.requests
          .slice(before)
          .filter((r) => r.method === 'GET' && r.url.includes('/executeQuery'));
        assert(reads.length > 0, 'no GET executeQuery read');
        const getLines = h.logs.matching(
          / net\.write [^\n]*method=GET/,
          mark,
          'page',
        );
        assert(getLines.length === 0, 'a GET read was logged as a write');
        // A shape the net does not pin: checked and blocked as before.
        const other = real(generated.email('gemini rename unpinned'));
        const unpinned = await tab.rename(`Ask ${other}`, {
          shape: 'unpinned',
        });
        assert(unpinned === 'failed', `the unpinned rename was ${unpinned}`);
        const clean = await tab.rename('Weekly plan');
        assert(clean === 'saved', `the clean rename was ${clean}`);
        return undefined;
      }),
  },
  {
    id: 'gemini-titles-sidebar-restored',
    title:
      'Gemini: a Recent chats row whose title the site made from a stand-in shows the real name in its bdi and its "More options for …" label, also after the list renders again; href and data-conversation-id stay',
    phase: 'P8.5',
    run: (h) =>
      withTabs(async (track) => {
        const person = real('Priya Venkataraman');
        const tab = track(await h.openTab(undefined, GEMINI));
        const sent = await tab.send(
          `Write a reference for ${person}, who works at ${real('Corvane Logistics')}.`,
          { newChat: true },
        );
        assertNoReal(sent.received, [person], 'the message');
        const standIn = /^Write a reference for (\S+ \S+), who works at /u.exec(
          sent.received,
        )?.[1];
        assert(standIn !== undefined, 'no stand-in name in the message');
        const id = tab.conversationId();
        assert(id !== null, 'no conversation ID');
        await tab.newChat();
        const shown = async (): Promise<GeminiRow | null> => {
          const row = await geminiRow(tab, id);
          return row !== null &&
            [row.text, row.label].every(
              (value) => value.includes(person) && !value.includes(standIn),
            )
            ? row
            : null;
        };
        const row = await waitFor(shown, 15_000, 'the row restored');
        assert(row.href === `/app/${id}`, "the row's link changed");
        assert(row.key === `c_${id}`, "the row's data-conversation-id changed");
        await tab.page.evaluate(() => {
          (Reflect.get(window, '__pv') as PageApi).rerenderTitles?.();
        });
        await waitFor(shown, 15_000, 'the row restored after a re-render');
        const stored = h.site.titles.get(id)?.title ?? '';
        assert(
          carries(stored, standIn) && !carries(stored, person),
          "the site's title changed",
        );
        return undefined;
      }),
  },
  {
    id: 'gemini-graphql-other-traffic',
    title:
      "Gemini: the send path's other traffic (the Authorization POST, a message that is not a send) passes with tier 2 only and silently, and no log line holds the header's value",
    phase: 'P8.5',
    run: (h) =>
      withTabs(async (track) => {
        const tab = track(await h.openTab(undefined, GEMINI));
        const mark = h.logs.mark();
        const call = (kind: 'auth' | 'other'): Promise<string> =>
          tab.page.evaluate(
            (which: 'auth' | 'other') =>
              (Reflect.get(window, '__gemini') as GeminiPageApi).traffic(which),
            kind,
          );
        for (const kind of ['auth', 'other'] as const) {
          const outcome = await call(kind);
          assert(outcome === 'sent', `the ${kind} request was ${outcome}`);
        }
        const lines = await waitFor(
          () => {
            const found = h.logs.matching(
              / net\.write category=background transport=xhr method=POST path=\/v1\/:id .* checked=skipped result=pass$/,
              mark,
              'page',
            );
            return found.length >= 2 ? found : null;
          },
          10_000,
          'two background lines for the path',
        );
        assert(
          lines.some((line) => line.text.includes('fields=count,ofs,headers')),
          'the Authorization POST was not logged by its key names',
        );
        const leaked = h.logs
          .matching(/SAPISID/, mark, 'page')
          .concat(h.logs.matching(/SAPISID/, mark, 'worker'));
        assert(leaked.length === 0, 'a log line holds the header');
        const asked = h.logs.matching(/ net\.verified /, mark, 'page');
        assert(asked.length === 0, 'other traffic waited for the full check');
        // The channel closing (live, 27 Dec 2026): an empty body is read as
        // nothing to check, not as unreadable; tier 2 still reads its URL.
        const email = real(generated.email('gemini channel close'));
        const closeMark = h.logs.mark();
        await tab.type(`Notes for ${email}`);
        await h.logs.waitFor(/ net\.draft count=1$/, closeMark, 30_000, 'page');
        const close = (header: string): Promise<string> =>
          tab.page.evaluate(
            (value: string) =>
              (Reflect.get(window, '__gemini') as GeminiPageApi).close(value),
            header,
          );
        assert(
          (await close('X-Goog-Ext: 1')) === 'sent',
          'a clean channel close was blocked',
        );
        await h.logs.waitFor(
          / net\.write category=background transport=beacon method=POST path=\/v1\/:id .*checked=skipped result=pass$/,
          closeMark,
          10_000,
          'page',
        );
        assert(
          (await close(`X-Note: ${email}`)) === 'blocked',
          'a channel close carrying the draft value was sent',
        );
        await h.logs.waitFor(
          / net\.blocked tier=2 category=background transport=beacon cause=masked$/,
          closeMark,
          10_000,
          'page',
        );
        assert(
          h.logs.matching(/ cause=unreadable/, closeMark, 'page').length === 0,
          'a channel close was read as unreadable',
        );
        return undefined;
      }),
  },
  {
    id: 'gemini-background-draft',
    title:
      'Gemini: background writes (batchexecute, play.google.com/log) carrying a value typed in the composer (not sent) are blocked without a notice; clean ones pass',
    phase: 'P8.5',
    run: (h) =>
      withTabs(async (track) => {
        const email = real(generated.email('gemini background'));
        const tab = track(await h.openTab(undefined, GEMINI));
        const mark = h.logs.mark();
        await tab.type(`Notes for ${email}`);
        await h.logs.waitFor(/ net\.draft count=1$/, mark, 30_000, 'page');
        const call = (kind: 'batch' | 'log', text: string): Promise<string> =>
          tab.page.evaluate(
            (which: 'batch' | 'log', value: string) => {
              const api = Reflect.get(window, '__gemini') as GeminiPageApi;
              return which === 'batch' ? api.batch(value) : api.log(value);
            },
            kind,
            text,
          );
        const batch = await call('batch', `to ${email}`);
        const log = await call('log', `edited text: to ${email}`);
        assert(batch === 'blocked', `the batchexecute RPC was ${batch}`);
        assert(log === 'blocked', `the log post was ${log}`);
        assert(
          (await call('batch', 'theme')) === 'sent',
          'a clean RPC was blocked',
        );
        assert(
          (await call('log', 'render')) === 'sent',
          'a clean log was blocked',
        );
        await sleep(1_000);
        const shown = (await tab.notices()).filter(
          (notice) => notice.title !== '(status)',
        );
        assert(
          shown.length === 0,
          `notices shown: ${shown.map((n) => n.title).join(', ')}`,
        );
        const silent = h.logs.matching(
          / write-notice\.silent category=background/,
          mark,
          'page',
        ).length;
        assert(silent >= 2, `${silent.toString()} silent blocks logged`);
        return undefined;
      }),
  },
  {
    id: 'gemini-hold-blocks-unmasked',
    title:
      'Gemini: a send the page makes itself (another message first, so its prompt is req1) with a value never masked is held, checked in full and blocked; a clean one is sent after the hold',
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
              (Reflect.get(window, '__gemini') as GeminiPageApi).streamSend(
                text,
              ),
            prompt,
          );
        // Only the full check finds a NINO (no email for the sync check).
        // The page's own request puts another message first, so its prompt
        // is at another request index than the one the send taught.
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
      'Gemini: hold time of the full check over a 20-turn chat: first send after a refresh (cold) and a later send (warm); only the query text is checked',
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
