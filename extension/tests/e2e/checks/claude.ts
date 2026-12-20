/**
 * claude.ai (P8.1): the same protection on the local claude.ai copy, built
 * from the claude.ai snapshots: masked sends of every live type, replies
 * restored, refresh, a new chat moved to its ID, the edit box, the document
 * panel left as written, the write check on a rename, and fail-closed after
 * an extension reload; since the P8.3 fix (owner's live re-run, 15 Dec
 * 2026) claude.ai's telemetry passing silently with tier 2 only, a Send
 * checked before a long write, and a name in a reply's file name restored
 * whole. Every person and organisation is fictional.
 */

/**
 * Machine data like claude.ai's telemetry carries, which the detectors
 * misread live (PHONE, BANK/IBAN): the published example IBAN, a published
 * example phone number, a made-up name. Never a value the user typed.
 */
const TELEMETRY = JSON.stringify({
  events: [
    {
      name: 'render',
      session: 'GB82 WEST 1234 5698 7654 32',
      ref: '0121 234 5678',
      message: 'Layout measured by Jordan Pierce at Northwind Analytics.',
    },
  ],
});

/** A long note of distinct ordinary sentences (several NER batches). */
const LONG_NOTE = Array.from(
  { length: 600 },
  (_, i) =>
    `Line ${(i + 1).toString()} of the audit checklist was reviewed and closed without changes.`,
).join(' ');
import { CLAUDE, waitFor, type Tab } from '../support/browser.ts';
import type { ClaudePageApi } from '../support/claude-page.ts';
import type { ReplyHandler } from '../support/site.ts';
import { generated, real } from '../support/values.ts';
import {
  assert,
  assertNoReal,
  carries,
  withTabs,
  type Check,
} from './common.ts';

/** Seven rule values and a name and an organisation, all fictional. */
function values(label: string) {
  return {
    email: real(generated.email(`claude ${label}`)),
    phone: real(generated.ukMobile(`claude ${label}`)),
    nino: real(generated.nino(`claude ${label}`)),
    cpf: real(generated.cpf(`claude ${label}`)),
    iban: real(generated.iban(`claude ${label}`)),
    ssn: real(generated.ssn(`claude ${label}`)),
    ip: real(generated.publicIpv4(`claude ${label}`)),
    person: real('Imogen Thackeray'),
    org: real('Corvane Logistics'),
  };
}

/** Opens a new chat in the edit box of the user message at `index`. */
async function editMessage(tab: Tab, index: number): Promise<void> {
  await tab.front();
  // The message renders after the send resolves (later on a slow device).
  const button = await waitFor(
    async () =>
      (await tab.page.$$('[data-testid="user-message-edit"]'))[index] ?? null,
    10_000,
    'edit button',
  );
  await button.click();
  await waitFor(() => tab.page.$('textarea'), 5_000, 'edit box');
}

export const claudeChecks: readonly Check[] = [
  {
    id: 'claude-masked-send',
    title:
      'claude.ai: a prompt with every live type and a name goes out with stand-ins only; the reply and a refresh show the real values',
    phase: 'P8.1',
    run: (h) =>
      withTabs(async (track) => {
        const v = values('send');
        const all = Object.values(v);
        const tab = track(await h.openTab(undefined, CLAUDE));
        const mark = h.logs.mark();
        const sent = await tab.send(
          `Write a reference for ${v.person}, who works at ${v.org}. Email ${v.email}, phone ${v.phone}, NI ${v.nino}, CPF ${v.cpf}, IBAN ${v.iban}, SSN ${v.ssn}, server ${v.ip}.`,
          { newChat: true },
        );
        assertNoReal(sent.received, all, 'the completion request');
        await h.logs.waitFor(/ send\.masked /, mark, 10_000, 'page');
        // The prompt identified itself; the tool definitions beside it
        // (names, an email and a phone number) got tier 2 only.
        await h.logs.waitFor(
          / net\.prompt-field path=prompt by=match$/,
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
        return undefined;
      }),
  },
  {
    id: 'claude-new-chat-migration',
    title:
      'claude.ai: a new chat at /new is masked as pending, moves to /chat/<uuid>, and the same value keeps its stand-in',
    phase: 'P8.1',
    run: (h) =>
      withTabs(async (track) => {
        const email = real(generated.email('claude migrate'));
        const tab = track(await h.openTab(undefined, CLAUDE));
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
    id: 'claude-edit-box',
    title:
      'claude.ai: an edit saved with Save, and one saved with Enter, go out masked; the real value shows in the edited message',
    phase: 'P8.1',
    run: (h) =>
      withTabs(async (track) => {
        const email = real(generated.email('claude edit save'));
        const phone = real(generated.ukMobile('claude edit enter'));
        const tab = track(await h.openTab(undefined, CLAUDE));
        await tab.send('Make a short list of three tasks.', { newChat: true });
        const before = h.site.requests.length;
        await editMessage(tab, 0);
        await tab.page.click('textarea', { count: 3 });
        await tab.page.keyboard.type(`Make a list that includes ${email}.`);
        await tab.page.click(
          '[data-cds="UserMessage"] button[data-cds="Button"]:not([data-cds-ghost])',
        );
        const saved = await waitFor(
          () =>
            h.site.requests
              .slice(before)
              .find((r) => CLAUDE.isMessageRequest(r)),
          15_000,
          'edit request',
        );
        assertNoReal(CLAUDE.promptOf(saved.body), [email], 'the saved edit');
        await tab.waitForText([email]);
        const next = h.site.requests.length;
        await editMessage(tab, 0);
        await tab.page.click('textarea', { count: 3 });
        await tab.page.keyboard.type(`Call ${phone} instead.`);
        await tab.page.keyboard.press('Enter');
        const entered = await waitFor(
          () =>
            h.site.requests.slice(next).find((r) => CLAUDE.isMessageRequest(r)),
          15_000,
          'edit request (Enter)',
        );
        assertNoReal(CLAUDE.promptOf(entered.body), [phone], 'the Enter edit');
        return undefined;
      }),
  },
  {
    id: 'claude-doc-panel',
    title:
      'claude.ai: the document panel (an editor) keeps the stand-in while the reply shows the real value',
    phase: 'P8.1',
    run: (h) =>
      withTabs(async (track) => {
        const email = real(generated.email('claude doc'));
        const tab = track(await h.openTab(undefined, CLAUDE));
        await tab.send(`Note the address ${email} for later.`, {
          newChat: true,
        });
        await tab.waitForText([email]);
        const docText = await waitFor(
          async () => {
            const text = await tab.page.$eval(
              '#doc-text',
              (el) => el.textContent,
            );
            return text.includes('@') ? text : null;
          },
          10_000,
          'document text',
        );
        assert(!carries(docText, email), 'the document panel was rewritten');
        return undefined;
      }),
  },
  {
    id: 'claude-rename-write-check',
    title:
      'claude.ai: a rename with an email in a body shape the net does not rewrite (an extra field) is stopped by the write check; a clean rename saves',
    phase: 'P8.1',
    run: (h) =>
      withTabs(async (track) => {
        const email = real(generated.email('claude rename'));
        const tab = track(await h.openTab(undefined, CLAUDE));
        await tab.send('Plan the week ahead.', { newChat: true });
        const mark = h.logs.mark();
        const blocked = await tab.rename(`Notes for ${email}`, {
          shape: 'unpinned',
        });
        assert(blocked === 'failed', `the rename was ${blocked}`);
        await h.logs.waitFor(
          / net\.write category=write transport=fetch method=PUT path=\/api\/organizations\/:id\/chat_conversations\/:id .* result=block$/,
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
    id: 'claude-rename-short-titles',
    title:
      'claude.ai: plain titles the model reads as an organisation ("Rota notes") save; a title naming an organisation with its legal form is still stopped',
    phase: 'P8.3',
    run: (h) =>
      withTabs(async (track) => {
        const tab = track(await h.openTab(undefined, CLAUDE));
        await tab.send('Plan the week ahead.', { newChat: true });
        const mark = h.logs.mark();
        // Plain titles blocked live or in the title measurement
        // (ml/calibration/titles-results.md) before the short-text rule.
        for (const title of [
          'Rota notes',
          'Lesson Plan',
          'Pricing Page Copy',
        ]) {
          const outcome = await tab.rename(title);
          assert(outcome === 'saved', `the rename "${title}" was ${outcome}`);
        }
        assert(
          h.logs.matching(/ write-check\.blocked /, mark, 'page').length === 0,
          'a plain title was blocked',
        );
        const org = real('Pemberton Analytics Ltd');
        // In a body shape the net does not rewrite, so the write check's
        // verdict shows (a pinned rename would mask it, P8.4).
        const blocked = await tab.rename(`Notes on ${org}`, {
          shape: 'unpinned',
        });
        assert(
          blocked === 'failed',
          `the rename with an organisation was ${blocked}`,
        );
        await h.logs.waitFor(
          / write-check\.blocked category=write kinds=ORG$/,
          mark,
          10_000,
          'page',
        );
        return undefined;
      }),
  },
  {
    id: 'claude-reload-fail-closed',
    title:
      'claude.ai: after an extension reload an open tab blocks sends with the prompt unchanged; a new tab masks again',
    phase: 'P8.1',
    run: (h) =>
      withTabs(async (track) => {
        const email = real(generated.email('claude orphan'));
        const old = track(await h.openTab(undefined, CLAUDE));
        await h.reloadExtension();
        const mark = h.logs.mark();
        const prompt = `Please email ${email} about the plan.`;
        await old.sendBlocked(prompt);
        await h.logs.waitFor(/ instance\.orphaned/, mark, 5_000, 'page');
        await old.pressEnterBlocked();
        assert((await old.editorText()) === prompt, 'the prompt changed');
        await h.logs.waitFor(/ guard\.blocked/, mark, 5_000, 'page');
        const fresh = track(await h.openTab(undefined, CLAUDE));
        const result = await fresh.send(prompt, { newChat: true });
        assertNoReal(result.received, [email], 'the message from a new tab');
        return undefined;
      }),
  },
  {
    id: 'claude-telemetry-silent',
    title:
      'claude.ai: its RUM, event logging and experience tracking pass with tier 2 only, silently, even with machine data the detectors misread',
    phase: 'P8.3',
    run: (h) =>
      withTabs(async (track) => {
        const tab = track(await h.openTab(undefined, CLAUDE));
        const before = h.site.requests.length;
        const mark = h.logs.mark();
        const rum = await tab.page.evaluate(
          (text: string) =>
            (Reflect.get(window, '__claude') as ClaudePageApi).rum(text),
          TELEMETRY,
        );
        const batch = await tab.request({
          transport: 'fetch',
          method: 'POST',
          url: '/api/event_logging/v2/batch',
          body: TELEMETRY,
        });
        const track_ = await tab.request({
          transport: 'fetch',
          method: 'POST',
          url: '/api/organizations/org-e2e/experiences/track',
          body: TELEMETRY,
        });
        assert(rum === 'sent', `the RUM post was ${rum}`);
        assert(batch === 'sent', `the event batch was ${batch}`);
        assert(track_ === 'sent', `the tracking post was ${track_}`);
        const paths = h.site.requests
          .slice(before)
          .map((r) => new URL(r.url, 'https://claude.ai').pathname);
        for (const path of [
          '/api/v2/rum',
          '/api/event_logging/v2/batch',
          '/api/organizations/org-e2e/experiences/track',
        ]) {
          assert(paths.includes(path), `${path} did not reach the site`);
        }
        const lines = h.logs
          .since(mark, 'page')
          .map((line) => line.text)
          .filter((line) => line.includes(' net.write '));
        const background = lines.filter((line) =>
          / net\.write category=background .* checked=skipped result=pass$/.test(
            line,
          ),
        );
        assert(
          background.length === 3,
          `${background.length.toString()} of 3 background lines: ${lines.join(' | ')}`,
        );
        assert(
          h.logs.matching(
            / (write-check\.blocked|net\.verified) /,
            mark,
            'page',
          ).length === 0,
          'the telemetry went through the full check',
        );
        const shown = (await tab.notices()).filter(
          (notice) => notice.title !== '(status)',
        );
        assert(shown.length === 0, 'a notice was shown');
        return undefined;
      }),
  },
  {
    id: 'claude-send-before-long-write',
    title:
      'claude.ai: a Send asked for while a long write is being checked is checked first (NER priority), not after the whole write',
    phase: 'P8.3',
    run: (h) =>
      withTabs(async (track) => {
        const person = real('Imogen Thackeray');
        const tab = track(await h.openTab(undefined, CLAUDE));
        // Loads the model first (its cold load is not what this checks).
        await tab.send('Please summarise the audit notes for me.', {
          newChat: true,
        });
        const mark = h.logs.mark();
        // An unknown write with a long note: its full check takes several
        // model batches.
        const write = tab.request({
          transport: 'fetch',
          method: 'POST',
          url: '/api/organizations/org-e2e/notes',
          body: JSON.stringify({ note: LONG_NOTE }),
        });
        await h.logs.waitFor(/ ner\.batch /, mark, 30_000, 'page');
        const sent = await tab.send(
          `Please ask ${person} about the open items on the audit checklist.`,
        );
        assertNoReal(sent.received, [person], 'the completion request');
        const outcome = await write;
        assert(outcome === 'sent', `the long write was ${outcome}`);
        const lines = h.logs.since(mark, 'page').map((line) => line.text);
        const message = lines.findIndex((line) =>
          / net\.write category=message .* result=pass$/.test(line),
        );
        const long = lines.findIndex((line) =>
          / net\.write category=write .*notes.* result=pass$/.test(line),
        );
        assert(message !== -1, 'no message line');
        assert(long !== -1, 'no line for the long write');
        assert(
          message < long,
          'the Send was checked only after the whole long write',
        );
        return undefined;
      }),
  },
  {
    id: 'claude-joined-name-restore',
    title:
      "claude.ai: a reply writing the name's stand-in as a file name (lower case, joined) shows the whole real name in that form",
    phase: 'P8.3',
    run: (h) => {
      const handler: ReplyHandler = (prompt) => {
        const m = /^Write a reference for (\S+) (\S+), who works at /.exec(
          prompt,
        );
        if (!m?.[1] || !m[2]) return null;
        const [first, last] = [m[1], m[2]];
        return {
          text: `Saved to memory as ${first.toLowerCase()}-${last}.md and ${first.toLowerCase()}_${last.toLowerCase()}.txt.`,
        };
      };
      h.site.replyWith(handler);
      return withTabs(async (track) => {
        const tab = track(await h.openTab(undefined, CLAUDE));
        const mark = h.logs.mark();
        const person = real('Priya Venkataraman');
        const sent = await tab.send(
          `Write a reference for ${person}, who works at ${real('Corvane Logistics')}.`,
          { newChat: true },
        );
        // The reply builder must have seen the stand-in, not the name.
        assertNoReal(sent.received, [person], 'the completion request');
        await tab.waitForText([
          real('priya-Venkataraman.md'),
          real('priya_venkataraman.txt'),
        ]);
        await h.logs.waitFor(
          / restore\.leak-check count=0$/,
          mark,
          15_000,
          'page',
        );
        return undefined;
      }).finally(() => {
        h.site.replyWith(null);
      });
    },
  },
  {
    id: 'claude-memory-cross-chat',
    title:
      "claude.ai: a stand-in from an earlier chat that the AI's memory repeats in a new chat (memory line and prose) shows the real name there",
    phase: 'P8.3',
    run: (h) => {
      let remembered: [string, string] | null = null;
      const handler: ReplyHandler = (prompt) => {
        const first = /^Write a reference for (\S+) (\S+), who works at /.exec(
          prompt,
        );
        if (first?.[1] && first[2]) {
          remembered = [first[1], first[2]];
          return { text: 'Here is the reference.' };
        }
        if (prompt.startsWith('What do you remember') && remembered) {
          const [given, family] = remembered;
          return {
            text: `Updated memory ${given.toLowerCase()}-${family.toLowerCase()}.md: you asked me to write a reference for ${given} ${family}.`,
          };
        }
        return null;
      };
      h.site.replyWith(handler);
      return withTabs(async (track) => {
        const person = real('Priya Venkataraman');
        const tab = track(await h.openTab(undefined, CLAUDE));
        const sent = await tab.send(
          `Write a reference for ${person}, who works at ${real('Corvane Logistics')}.`,
          { newChat: true },
        );
        assertNoReal(sent.received, [person], 'the completion request');
        assert(remembered !== null, 'the reply builder saw no stand-in name');
        // A new chat: this conversation never masked the name.
        const mark = h.logs.mark();
        await tab.send('What do you remember about my colleague?', {
          newChat: true,
        });
        await tab.waitForText([
          real('priya-venkataraman.md'),
          `write a reference for ${person}`,
        ]);
        await h.logs.waitFor(
          / restore\.cross count=\d+ ambiguous=0$/,
          mark,
          10_000,
          'page',
        );
        return undefined;
      }).finally(() => {
        h.site.replyWith(null);
      });
    },
  },
];
