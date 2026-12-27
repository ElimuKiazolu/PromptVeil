/**
 * The in-page layer (P9.1): the status mark next to the composer and the
 * Review panel with each of its choices, on the ChatGPT, claude.ai and
 * Gemini copies. The layer's shadow root is closed, so the checks find its
 * controls through the accessibility tree, as assistive technology does.
 *
 * Values sent as written by the user's choice are made up here and never
 * registered as real values (the audit would count them); every value that
 * stays masked is.
 */
import type { ElementHandle } from 'puppeteer-core';
import {
  CHATGPT,
  CLAUDE,
  GEMINI,
  sleep,
  waitFor,
  type Harness,
  type SiteProfile,
  type Tab,
} from '../support/browser.ts';
import { generated, real } from '../support/values.ts';
import {
  assert,
  assertNoReal,
  carries,
  withTabs,
  type Check,
} from './common.ts';

const SITES: readonly { name: string; profile: SiteProfile }[] = [
  { name: 'ChatGPT', profile: CHATGPT },
  { name: 'claude.ai', profile: CLAUDE },
  { name: 'Gemini', profile: GEMINI },
];

/**
 * libphonenumber's French example mobile number written without spaces:
 * valid only outside the browser's region (en-US here), so the detector
 * reads it as "possible".
 */
const POSSIBLE_PHONE = '0612345678';

/** A control of the layer by its role and accessible name. */
export async function control(
  tab: Tab,
  role: string,
  name: string,
  timeout = 10_000,
): Promise<ElementHandle> {
  const selector = `::-p-aria([name="${name}"][role="${role}"])`;
  return waitFor(() => tab.page.$(selector), timeout, `${role} "${name}"`);
}

async function hasControl(tab: Tab, role: string, name: string) {
  return (
    (await tab.page.$(`::-p-aria([name="${name}"][role="${role}"])`)) !== null
  );
}

/** The panel's title for a number of items. */
function panelTitle(count: number): string {
  return count === 1
    ? 'PromptVeil found 1 item'
    : `PromptVeil found ${count.toString()} items`;
}

/** Waits for the Review panel. */
function panel(tab: Tab, count: number): Promise<ElementHandle> {
  return control(tab, 'dialog', panelTitle(count));
}

/** Picks a choice for a value ("What to do with this phone number"). */
async function choose(
  tab: Tab,
  label: string,
  choice: 'mask' | 'release' | 'always' | 'never' | 'own',
): Promise<void> {
  const select = await control(
    tab,
    'combobox',
    `What to do with this ${label}`,
  );
  await select.select(choice);
}

/** Types a prompt and opens the panel with the shortcut (Alt+Shift+P). */
async function review(tab: Tab, prompt: string): Promise<void> {
  await tab.type(prompt);
  await sleep(400);
  await tab.page.keyboard.down('Alt');
  await tab.page.keyboard.down('Shift');
  await tab.page.keyboard.press('KeyP');
  await tab.page.keyboard.up('Shift');
  await tab.page.keyboard.up('Alt');
}

/** Clicks Send protected; resolves with the prompt the site received. */
async function sendProtected(tab: Tab, h: Harness): Promise<string> {
  const before = h.site.requests.length;
  await (await control(tab, 'button', 'Send protected')).click();
  const request = await waitFor(
    () =>
      h.site.requests
        .slice(before)
        .find((r) => tab.profile.isMessageRequest(r)),
    20_000,
    'message request',
  );
  return tab.profile.promptOf(request.body);
}

/** No message request reaches the site for `ms`. */
async function nothingSent(tab: Tab, h: Harness, ms = 2_000): Promise<void> {
  const before = h.site.requests.length;
  await sleep(ms);
  assert(
    !h.site.requests.slice(before).some((r) => tab.profile.isMessageRequest(r)),
    'a message request reached the site',
  );
}

/**
 * A first-party write of `text` on the copy: by fetch (the full write
 * check runs) or by XHR (the net's synchronous checks only).
 */
function writeText(
  tab: Tab,
  text: string,
  transport: 'fetch' | 'xhr' = 'fetch',
) {
  switch (tab.profile.host) {
    case CLAUDE.host:
      return tab.request({
        transport,
        method: 'POST',
        url: '/api/organizations/org-e2e/notes',
        body: JSON.stringify({ note: text }),
      });
    case GEMINI.host:
      return tab.request({
        transport,
        method: 'POST',
        url: '/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery',
        body: JSON.stringify({
          querySignature: 'e2e',
          variables: { note: text },
        }),
      });
    default:
      return tab.request({
        transport,
        method: 'PATCH',
        url: `/backend-api/conversation/${tab.conversationId() ?? 'none'}`,
        body: JSON.stringify({ title: text }),
      });
  }
}

/** The mark's accessible name ("PromptVeil: …"). */
export async function markName(tab: Tab): Promise<string> {
  const tree = await tab.page.accessibility.snapshot({
    interestingOnly: false,
  });
  let found = '';
  const walk = (node: typeof tree): void => {
    if (node === null || found !== '') return;
    if (
      node.role === 'button' &&
      node.name?.startsWith('PromptVeil: ') === true
    ) {
      found = node.name;
      return;
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return found;
}

async function waitForMark(
  tab: Tab,
  text: string,
  timeout = 10_000,
): Promise<true> {
  // The mark shows only while the composer is on screen (a long run fills
  // the copy's page).
  await tab.page.$eval(tab.profile.editor, (el) => {
    el.scrollIntoView({ block: 'center' });
  });
  return waitFor(
    async () => (await markName(tab)) === `PromptVeil: ${text}` || null,
    timeout,
    `the mark to say "${text}"`,
  );
}

/** Runs `body` once per site copy, each in its own new chat. */
async function eachSite(
  h: Harness,
  body: (tab: Tab, site: string) => Promise<void>,
): Promise<string> {
  for (const { name, profile } of SITES) {
    await withTabs(async (track) => {
      const tab = track(await h.openTab(undefined, profile));
      try {
        await body(tab, name);
      } catch (error) {
        throw new Error(
          `${name}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
    });
  }
  return SITES.map((site) => site.name).join(', ');
}

/** Sets settings in the extension's storage (the worker's context). */
async function setStored(h: Harness, values: Record<string, unknown>) {
  const worker = await h.worker();
  await worker.evaluate(async (entries) => {
    const area = Reflect.get(
      Reflect.get(
        Reflect.get(globalThis, 'chrome') as object,
        'storage',
      ) as object,
      'local',
    ) as { set(items: Record<string, unknown>): Promise<void> };
    await area.set(entries);
  }, values);
}

/** Removes the user's rules for a value through the dev helper. */
async function removeRules(h: Harness, value: string | null): Promise<number> {
  const worker = await h.worker();
  return worker.evaluate((target) => {
    const dev = Reflect.get(globalThis, 'promptveilDev') as {
      removeRules(value: string | null): Promise<number>;
    };
    return dev.removeRules(target);
  }, value);
}

/** Calls the Gemini copy's page API. */
function gemini(tab: Tab, call: 'holdReplies' | 'finishReplies') {
  return tab.page.evaluate((name) => {
    const api = Reflect.get(window, '__gemini') as Record<string, () => void>;
    api[name]?.();
  }, call);
}

export const reviewChecks: readonly Check[] = [
  {
    id: 'review-possible-opens',
    title:
      'a prompt with a "possible" value opens the Review panel before anything is sent; masked by default, Send protected sends the stand-in and the reply shows the real value (all three copies)',
    phase: 'P9.1',
    run: (h) =>
      eachSite(h, async (tab) => {
        const prompt = `Please add ${POSSIBLE_PHONE} to the list.`;
        real(POSSIBLE_PHONE);
        await tab.type(prompt);
        await sleep(400);
        const before = h.site.requests.length;
        await tab.page.keyboard.press('Enter');
        await panel(tab, 1);
        assert(
          !h.site.requests
            .slice(before)
            .some((r) => tab.profile.isMessageRequest(r)),
          'the message was sent before a choice',
        );
        const received = await sendProtected(tab, h);
        assertNoReal(received, [POSSIBLE_PHONE], 'the message');
        await tab.waitForText([POSSIBLE_PHONE]);
      }),
  },
  {
    id: 'review-send-as-written',
    title:
      'send as written lets exactly that value through in that message (the net agrees, no block); the same value in another write is still stopped (fail closed)',
    phase: 'P9.1',
    run: (h) =>
      eachSite(h, async (tab, site) => {
        // Never registered: the user sends it as written on purpose.
        const email = generated.email(`released ${site}`);
        await review(tab, `Forward this to ${email} please.`);
        await panel(tab, 1);
        await choose(tab, 'email', 'release');
        const received = await sendProtected(tab, h);
        assert(carries(received, email), 'the email was not sent as written');
        const outcome = await writeText(tab, `Notes for ${email}`);
        assert(outcome === 'blocked', `the other write was ${outcome}`);
      }),
  },
  {
    id: 'review-cancel',
    title:
      'Cancel (and Esc) in the Review panel sends nothing and leaves the prompt as typed; the mark is back to on',
    phase: 'P9.1',
    run: (h) =>
      eachSite(h, async (tab, site) => {
        const email = real(generated.email(`cancel ${site}`));
        const prompt = `Please write to ${email}.`;
        await review(tab, prompt);
        await panel(tab, 1);
        await (await control(tab, 'button', 'Cancel')).click();
        await nothingSent(tab, h);
        assert((await tab.editorText()).includes(email), 'the prompt changed');
        assert(
          !(await hasControl(tab, 'dialog', panelTitle(1))),
          'the panel stayed',
        );
        await waitForMark(tab, 'PromptVeil is on for this chat');
        // Esc closes it too.
        await tab.page.keyboard.down('Alt');
        await tab.page.keyboard.down('Shift');
        await tab.page.keyboard.press('KeyP');
        await tab.page.keyboard.up('Shift');
        await tab.page.keyboard.up('Alt');
        await panel(tab, 1);
        await tab.page.keyboard.press('Escape');
        await nothingSent(tab, h, 1_000);
        assert(
          !(await hasControl(tab, 'dialog', panelTitle(1))),
          'Esc did not close the panel',
        );
      }),
  },
  {
    id: 'review-always-mask',
    title:
      'always mask: a well-known name the panel lists as sent as written is masked now and, without the panel, in a later chat',
    phase: 'P9.1',
    run: (h) =>
      eachSite(h, async (tab) => {
        // A public name no other check uses: the rule made here stays in the
        // vault for the rest of the run. Checked here, not by the audit.
        const name = 'Nelson Mandela';
        const prompt = 'Summarise what Nelson Mandela said about education.';
        await review(tab, prompt);
        await panel(tab, 1);
        await choose(tab, 'name', 'always');
        const first = await sendProtected(tab, h);
        assertNoReal(first, [name], 'the first message');
        await tab.waitForText([name]);
        const later = await tab.send(prompt, { newChat: true });
        assertNoReal(later.received, [name], 'the later message');
      }),
  },
  {
    id: 'review-never-mask',
    title:
      'never mask: the value goes out as written now and in later chats without the panel, and the net lets it through in other writes too',
    phase: 'P9.1',
    run: (h) =>
      eachSite(h, async (tab, site) => {
        const email = generated.email(`never ${site}`);
        await review(tab, `Please copy ${email} on this.`);
        await panel(tab, 1);
        await choose(tab, 'email', 'never');
        const first = await sendProtected(tab, h);
        assert(carries(first, email), 'the email was masked');
        const later = await tab.send(`Copy ${email} again.`, { newChat: true });
        assert(carries(later.received, email), 'the later email was masked');
        const outcome = await writeText(tab, `Notes for ${email}`);
        assert(outcome !== 'blocked', 'the write with the value was blocked');
      }),
  },
  {
    id: 'review-own-stand-in',
    title:
      'own stand-in: an unsafe one (a deliverable email) is refused with a reason; a reserved-domain one is sent, restored in the reply, and used again in a later chat',
    phase: 'P9.1',
    run: (h) =>
      eachSite(h, async (tab, site) => {
        const email = real(generated.email(`own ${site}`));
        const label = site.replace(/[^a-z]/giu, '').toLowerCase();
        const own = `dana.reed.${label}@example.net`;
        await review(tab, `Invite ${email} to the call.`);
        await panel(tab, 1);
        await choose(tab, 'email', 'own');
        const input = await control(tab, 'textbox', 'Your stand-in');
        await input.type(`dana.reed.${label}@gmail.com`);
        const send = await control(tab, 'button', 'Send protected');
        assert(
          (await send.evaluate((el) => el.getAttribute('aria-disabled'))) ===
            'true',
          'a deliverable stand-in was accepted',
        );
        // Select what was typed and type over it.
        await input.focus();
        await tab.page.keyboard.down('Control');
        await tab.page.keyboard.press('KeyA');
        await tab.page.keyboard.up('Control');
        await tab.page.keyboard.type(own);
        await waitFor(
          async () =>
            (await send.evaluate((el) => el.getAttribute('aria-disabled'))) ===
              'false' || null,
          5_000,
          'Send to be enabled',
        );
        const received = await sendProtected(tab, h);
        assertNoReal(received, [email], 'the message');
        assert(received.includes(own), 'the own stand-in was not sent');
        await tab.waitForText([email]);
        const later = await tab.send(`Remind ${email} tomorrow.`, {
          newChat: true,
        });
        assert(
          later.received.includes(own),
          'the later chat did not use the own stand-in',
        );
      }),
  },
  {
    id: 'mark-states',
    title:
      'the status mark: on beside the composer, the masked count after a send, paused when the site is switched off in settings (sends go as typed, the net stands down), on again after',
    phase: 'P9.1',
    run: async (h) => {
      const notes: string[] = [];
      try {
        await eachSite(h, async (tab, site) => {
          await waitForMark(tab, 'PromptVeil is on for this chat');
          const email = real(generated.email(`mark ${site}`));
          await tab.send(`Write to ${email}.`, { newChat: true });
          await waitForMark(
            tab,
            'PromptVeil protected 1 item in your last message',
          );
          const id =
            tab.profile.host === CLAUDE.host
              ? 'claude'
              : tab.profile.host === GEMINI.host
                ? 'gemini'
                : 'chatgpt';
          await setStored(h, { sites: { [id]: { enabled: false } } });
          const siteName =
            id === 'chatgpt'
              ? 'ChatGPT'
              : id === 'claude'
                ? 'Claude'
                : 'Gemini';
          await waitForMark(
            tab,
            `PromptVeil is paused on ${siteName}. Messages go out as you type them.`,
          );
          // Never registered: paused, it goes out as typed.
          const plain = generated.email(`paused ${site}`);
          const sent = await tab.send(`Paused note for ${plain}.`);
          assert(carries(sent.received, plain), 'a paused send was masked');
          await setStored(h, { sites: {} });
          await waitForMark(tab, 'PromptVeil is on for this chat');
          const again = real(generated.email(`resumed ${site}`));
          const resumed = await tab.send(`Write to ${again}.`);
          assertNoReal(resumed.received, [again], 'the resumed message');
          notes.push(site);
        });
      } finally {
        await setStored(h, { sites: {} });
      }
      return notes.join(', ');
    },
  },
  {
    id: 'gemini-send-while-answering',
    title:
      'Gemini: a clean send goes out; while a reply is still being written (Stop shown) a second send is held with "Gemini is still answering", the prompt kept; once the reply ends it goes out',
    phase: 'P9.2',
    run: (h) =>
      withTabs(async (track) => {
        const tab = track(await h.openTab(undefined, GEMINI));
        const first = await tab.send('hello', { newChat: true });
        assert(first.received === 'hello', 'the clean send did not go out');
        await gemini(tab, 'holdReplies');
        await tab.send('Hello again, a plain question.');
        await tab.type('And one more plain question.');
        await sleep(400);
        await tab.page.keyboard.press('Enter');
        await nothingSent(tab, h, 1_500);
        await waitForMark(
          tab,
          'Gemini is still answering. Nothing was sent; send again when it has finished.',
        );
        assert(
          (await tab.editorText()).includes('And one more plain question.'),
          'the prompt changed',
        );
        await gemini(tab, 'finishReplies');
        await sleep(800);
        const before = h.site.requests.length;
        await tab.page.focus(tab.profile.editor);
        await tab.page.keyboard.press('Enter');
        const request = await waitFor(
          () =>
            h.site.requests
              .slice(before)
              .find((r) => tab.profile.isMessageRequest(r)),
          10_000,
          'the send after the reply',
        );
        assert(
          tab.profile.promptOf(request.body) === 'And one more plain question.',
          'the held prompt was not sent as typed',
        );
        return undefined;
      }),
  },
  {
    id: 'review-never-mask-removed',
    title:
      'removing a never-mask rule takes effect at once, without a reload: the value is masked again on the next send and the net stops it in other writes',
    phase: 'P9.2',
    run: (h) =>
      eachSite(h, async (tab, site) => {
        // Sent as written while the rule stands: never registered.
        const email = generated.email(`never removed ${site}`);
        await review(tab, `Please copy ${email} on this.`);
        await panel(tab, 1);
        await choose(tab, 'email', 'never');
        const first = await sendProtected(tab, h);
        assert(carries(first, email), 'the email was masked under the rule');
        // An XHR write gets only the net's own checks (tier 1 and 2).
        assert(
          (await writeText(tab, `Notes for ${email}`, 'xhr')) !== 'blocked',
          'the write was blocked under the rule',
        );
        assert((await removeRules(h, email)) === 1, 'the rule was not removed');
        await sleep(1_000);
        assert(
          (await writeText(tab, `Notes for ${email}`, 'xhr')) === 'blocked',
          'the net still let the value through after the rule was removed',
        );
        const again = await tab.send(`Copy ${email} again.`);
        assert(
          !carries(again.received, email),
          'the value went out as written after the rule was removed',
        );
      }),
  },
];
