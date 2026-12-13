/**
 * claude.ai (P8.1): the same protection on the local claude.ai copy, built
 * from the claude.ai snapshots: masked sends of every live type, replies
 * restored, refresh, a new chat moved to its ID, the edit box, the document
 * panel left as written, the write check on a rename, and fail-closed after
 * an extension reload. Every person and organisation is fictional.
 */
import { CLAUDE, waitFor, type Tab } from '../support/browser.ts';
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
  const buttons = await tab.page.$$('[data-testid="user-message-edit"]');
  const button = buttons[index];
  if (!button) throw new Error('no edit button');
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
      'claude.ai: a rename with an email is stopped by the write check; a clean rename saves',
    phase: 'P8.1',
    run: (h) =>
      withTabs(async (track) => {
        const email = real(generated.email('claude rename'));
        const tab = track(await h.openTab(undefined, CLAUDE));
        await tab.send('Plan the week ahead.', { newChat: true });
        const mark = h.logs.mark();
        const blocked = await tab.rename(`Notes for ${email}`);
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
];
