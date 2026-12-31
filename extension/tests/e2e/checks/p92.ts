/**
 * P9.2 on the ChatGPT, claude.ai and Gemini copies: restored-value
 * tooltips, the real-values view of cards and canvases, copy restoration,
 * the rename box's real title, the status mark's last-send summary and the
 * "Review every send" mode, and the stand-in recipient warning. Controls of
 * the closed layer are found through the accessibility tree.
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
import { assert, carries, withTabs, type Check } from './common.ts';
import { chatWithCard } from './writes.ts';

const SITES: readonly { name: string; profile: SiteProfile }[] = [
  { name: 'ChatGPT', profile: CHATGPT },
  { name: 'claude.ai', profile: CLAUDE },
  { name: 'Gemini', profile: GEMINI },
];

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

const aria = (role: string, name: string): string =>
  `::-p-aria([name="${name}"][role="${role}"])`;

function control(
  tab: Tab,
  role: string,
  name: string,
  timeout = 10_000,
): Promise<ElementHandle> {
  return waitFor(
    () => tab.page.$(aria(role, name)),
    timeout,
    `${role} "${name}"`,
  );
}

/** Every text in the accessibility tree under nodes with `role`. */
export async function axTexts(tab: Tab, role: string): Promise<string[]> {
  const tree = await tab.page.accessibility.snapshot({
    interestingOnly: false,
  });
  const out: string[] = [];
  const textOf = (node: NonNullable<typeof tree>): string =>
    [node.name ?? '', ...(node.children ?? []).map(textOf)]
      .filter((part) => part !== '')
      .join(' ');
  const walk = (node: typeof tree): void => {
    if (node === null) return;
    if (node.role === role) out.push(textOf(node));
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return out;
}

/** The stand-in email in a received prompt. */
export function emailIn(text: string): string {
  const match = /[\w.+-]+@[\w.-]+\.[a-z]{2,}/iu.exec(text);
  assert(match !== null, 'no email in the received prompt');
  return match[0];
}

/** The centre of the last on-screen text of `value` on the page. */
async function pointOf(tab: Tab, value: string) {
  await tab.page.evaluate((target) => {
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    let last: Text | null = null;
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      if (n instanceof Text && n.data.includes(target)) last = n;
    }
    last?.parentElement?.scrollIntoView({ block: 'center' });
  }, value);
  await sleep(200);
  return tab.page.evaluate((target) => {
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    let last: Text | null = null;
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      if (n instanceof Text && n.data.includes(target)) last = n;
    }
    if (last === null) return null;
    const range = document.createRange();
    const start = last.data.lastIndexOf(target);
    range.setStart(last, start);
    range.setEnd(last, start + target.length);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }, value);
}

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

/** Lets the copy read and write the clipboard (test only). */
async function allowClipboard(h: Harness, tab: Tab): Promise<void> {
  await h.browser.defaultBrowserContext().setPermission(
    `https://${tab.profile.host}`,
    { permission: { name: 'clipboard-read' }, state: 'granted' },
    {
      permission: { name: 'clipboard-write', allowWithoutSanitization: true },
      state: 'granted',
    },
  );
}

function readClipboard(tab: Tab): Promise<string> {
  return tab.page.evaluate(() => navigator.clipboard.readText());
}

/**
 * A copy button as the sites make them, added by the page's own script:
 * writeText, write with plain text and HTML, or the editing command on a
 * hidden text field.
 */
async function siteCopyButton(
  tab: Tab,
  kind: 'writeText' | 'write' | 'handler',
  text: string,
): Promise<void> {
  await tab.page.evaluate(
    (how, content) => {
      document.getElementById('pv-copy')?.remove();
      const button = document.createElement('button');
      button.id = 'pv-copy';
      button.type = 'button';
      button.textContent = 'Copy';
      button.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:9';
      button.addEventListener('click', () => {
        if (how === 'writeText') {
          void navigator.clipboard.writeText(content);
        } else if (how === 'write') {
          void navigator.clipboard.write([
            new ClipboardItem({
              'text/plain': new Blob([content], { type: 'text/plain' }),
              'text/html': new Blob([`<p>${content}</p>`], {
                type: 'text/html',
              }),
            }),
          ]);
        }
      });
      // A copy handler that sets the data itself (code blocks, menus).
      document.oncopy =
        how === 'handler'
          ? (event: ClipboardEvent) => {
              event.clipboardData?.setData('text/plain', content);
              event.preventDefault();
            }
          : null;
      document.body.append(button);
    },
    kind,
    text,
  );
}

export const p92Checks: readonly Check[] = [
  {
    id: 'restored-tooltip',
    title:
      'a restored value shows "Restored by PromptVeil", its type and the stand-in (partly hidden) on hover, and with Alt+Shift+R from the keyboard; the page text is unchanged',
    phase: 'P9.2',
    run: (h) =>
      eachSite(h, async (tab, site) => {
        const email = real(generated.email(`tooltip ${site}`));
        const sent = await tab.send(`Write to ${email} today.`, {
          newChat: true,
        });
        const standIn = emailIn(sent.received);
        await tab.waitForText([email]);
        // The text around the value, as the page shows it.
        const around = (): Promise<string> =>
          tab.page.evaluate((target) => {
            const walker = document.createTreeWalker(
              document.body,
              NodeFilter.SHOW_TEXT,
            );
            let last: Text | null = null;
            for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
              if (n instanceof Text && n.data.includes(target)) last = n;
            }
            return last?.parentElement?.textContent ?? '';
          }, email);
        await sleep(1_600);
        const before = await around();
        const point = await pointOf(tab, email);
        assert(point !== null, 'the real value is not on the page');
        await tab.page.mouse.move(point.x, point.y);
        const shown = await waitFor(
          async () =>
            (await axTexts(tab, 'dialog')).find((text) =>
              text.includes('Restored by PromptVeil'),
            ) ?? null,
          5_000,
          'the tooltip',
        );
        assert(shown.includes('Email'), 'the tooltip does not name the type');
        assert(!shown.includes(standIn), 'the stand-in was shown in full');
        assert(!carries(shown, email), 'the tooltip shows the real value');
        assert((await around()) === before, 'the page text changed');
        await tab.page.mouse.move(2, 2);
        await sleep(600);
        await tab.page.focus(tab.profile.editor);
        await tab.page.keyboard.down('Alt');
        await tab.page.keyboard.down('Shift');
        await tab.page.keyboard.press('KeyR');
        await tab.page.keyboard.up('Shift');
        await tab.page.keyboard.up('Alt');
        await control(tab, 'button', 'Show the whole stand-in', 5_000);
        await tab.page.keyboard.press('Escape');
      }),
  },
  {
    id: 'card-real-values',
    title:
      'a card or canvas holding stand-ins (ChatGPT writing card, claude.ai document, Gemini canvas) offers a view-only dialog with the real values; the card keeps its stand-ins',
    phase: 'P9.2',
    run: (h) =>
      eachSite(h, async (tab, site) => {
        let email: string;
        let card: string;
        if (tab.profile === CHATGPT) {
          email = await chatWithCard(h, tab, `card view ${site}`);
          card = '[data-card]';
        } else {
          email = real(generated.email(`card view ${site}`));
          await tab.send(`Note the address ${email} for later.`, {
            newChat: true,
          });
          await tab.waitForText([email]);
          card = tab.profile === CLAUDE ? '#doc-text' : '#canvas-editor';
        }
        await tab.page.$eval(card, (el) => {
          el.scrollIntoView({ block: 'center' });
        });
        const cardBefore = await tab.page.$eval(card, (el) => el.textContent);
        const open = await control(
          tab,
          'button',
          'Show this card with real values (view only)',
        );
        await open.click();
        const view = await waitFor(
          async () =>
            (await axTexts(tab, 'dialog')).find((text) =>
              text.includes('Real values (view only)'),
            ) ?? null,
          5_000,
          'the view',
        );
        assert(
          view.includes('still holds stand-ins'),
          'the view is not marked',
        );
        assert(carries(view, email), 'the view does not show the real value');
        const cardAfter = await tab.page.$eval(card, (el) => el.textContent);
        assert(cardAfter === cardBefore, 'the card was changed');
        await tab.page.keyboard.press('Escape');
      }),
  },
  {
    id: 'copy-restored',
    title:
      'the site’s Copy actions (writeText, write with HTML, a copy handler that sets the data) put the real values of this chat on the clipboard; a selection copy already does',
    phase: 'P9.2',
    run: (h) =>
      eachSite(h, async (tab, site) => {
        await allowClipboard(h, tab);
        const email = real(generated.email(`copy ${site}`));
        const sent = await tab.send(`Write to ${email} today.`, {
          newChat: true,
        });
        const standIn = emailIn(sent.received);
        await tab.waitForText([email]);
        for (const kind of ['writeText', 'write', 'handler'] as const) {
          await siteCopyButton(tab, kind, `Reply: write to ${standIn}.`);
          if (kind === 'handler') {
            await tab.page.focus(tab.profile.editor);
            await tab.page.keyboard.down('Control');
            await tab.page.keyboard.press('KeyC');
            await tab.page.keyboard.up('Control');
          } else {
            await tab.page.click('#pv-copy');
          }
          const copied = await waitFor(
            async () => {
              const text = await readClipboard(tab);
              return text.startsWith('Reply:') ? text : null;
            },
            5_000,
            `the ${kind} copy`,
          );
          assert(
            copied === `Reply: write to ${email}.`,
            `the ${kind} copy holds the stand-in`,
          );
          await tab.page.evaluate(() => navigator.clipboard.writeText('-'));
        }
        await tab.page.evaluate(() => {
          document.oncopy = null;
        });
        // Selection copy of the restored reply.
        await tab.page.evaluate((target) => {
          const walker = document.createTreeWalker(
            document.body,
            NodeFilter.SHOW_TEXT,
          );
          let last: Text | null = null;
          for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
            if (n instanceof Text && n.data.includes(target)) last = n;
          }
          if (last === null) return;
          const start = last.data.lastIndexOf(target);
          const range = document.createRange();
          range.setStart(last, start);
          range.setEnd(last, start + target.length);
          const selection = getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        }, email);
        await tab.page.keyboard.down('Control');
        await tab.page.keyboard.press('KeyC');
        await tab.page.keyboard.up('Control');
        await sleep(300);
        assert(
          (await readClipboard(tab)) === email,
          'the selection copy does not hold the real value',
        );
      }),
  },
  {
    id: 'site-fields-keep-stand-ins',
    title:
      'fields the site filled with stand-ins (the rename box until its live selector is known, a search box) keep them on focus: no real value is written where the page may send it unmasked',
    phase: 'P9.2',
    run: (h) =>
      eachSite(h, async (tab, site) => {
        const email = real(generated.email(`fields ${site}`));
        const sent = await tab.send(`Write to ${email} today.`, {
          newChat: true,
        });
        const standIn = emailIn(sent.received);
        await tab.waitForText([email]);
        await tab.page.evaluate((title) => {
          const rename = document.getElementById('rename-input');
          if (rename instanceof HTMLInputElement) rename.value = title;
          const search = document.createElement('input');
          search.type = 'search';
          search.id = 'pv-search';
          search.value = title;
          document.body.append(search);
        }, `Notes for ${standIn}`);
        for (const selector of ['#rename-input', '#pv-search']) {
          await tab.page.focus(selector);
          await sleep(300);
          const value = await tab.page.$eval(selector, (el) =>
            el instanceof HTMLInputElement ? el.value : '',
          );
          assert(
            !carries(value, email),
            `${selector} was given the real value`,
          );
          assert(value.includes(standIn), `${selector} lost the stand-in`);
        }
      }),
  },
  {
    id: 'get-url-silent-check',
    title:
      'a read (GET) from the site’s own host whose URL carries a value typed in the composer (not sent) is blocked silently; a clean read passes',
    phase: 'P9.2',
    run: (h) =>
      eachSite(h, async (tab, site) => {
        const email = real(generated.email(`get url ${site}`));
        const mark = h.logs.mark();
        await tab.type(`Search for ${email} please`);
        await h.logs.waitFor(/net\.draft count=[1-9]/, mark, 10_000);
        const path =
          tab.profile === CLAUDE
            ? '/api/search'
            : tab.profile === GEMINI
              ? '/_/BardChatUi/search'
              : '/backend-api/search';
        const withValue = await tab.request({
          transport: 'fetch',
          method: 'GET',
          url: `${path}?q=${encodeURIComponent(email)}`,
          body: null,
        });
        assert(
          withValue === 'blocked',
          `the read with the value was ${withValue}`,
        );
        const clean = await tab.request({
          transport: 'fetch',
          method: 'GET',
          url: `${path}?q=weekly%20plan`,
          body: null,
        });
        assert(clean !== 'blocked', 'a clean read was blocked');
        const shown = (await tab.notices()).filter(
          (notice) => notice.title !== '(status)',
        );
        assert(shown.length === 0, 'a notice was shown for a read');
      }),
  },
  {
    id: 'mark-summary-and-review-every-send',
    title:
      'the mark with an empty composer shows the last send (count, types, stand-ins, stopped requests); with "Review every send" on, a send with a masked value opens the panel',
    phase: 'P9.2',
    run: async (h) => {
      try {
        return await eachSite(h, async (tab, site) => {
          const email = real(generated.email(`summary ${site}`));
          const sent = await tab.send(`Write to ${email} today.`, {
            newChat: true,
          });
          const standIn = emailIn(sent.received);
          await tab.page.$eval(tab.profile.editor, (el) => {
            el.scrollIntoView({ block: 'center' });
          });
          await sleep(5_000);
          const mark = await control(
            tab,
            'button',
            'PromptVeil: PromptVeil is on for this chat',
          );
          await mark.click();
          const summary = await waitFor(
            async () =>
              (await axTexts(tab, 'dialog')).find((text) =>
                text.includes('Your last message'),
              ) ?? null,
            5_000,
            'the summary',
          );
          assert(
            summary.includes('1 item was replaced by a stand-in'),
            'the summary does not count the value',
          );
          assert(summary.includes(standIn), 'the summary lacks the stand-in');
          assert(summary.includes('Email'), 'the summary lacks the type');
          assert(!carries(summary, email), 'the summary shows a real value');
          assert(
            summary.includes('No requests stopped on this page.'),
            'the stopped count is missing',
          );
          await tab.page.keyboard.press('Escape');
          await setStored(h, { mode: 'review' });
          await sleep(500);
          const other = real(generated.email(`every send ${site}`));
          await tab.type(`Write to ${other} too.`);
          await sleep(400);
          await tab.page.keyboard.press('Enter');
          await control(tab, 'dialog', 'PromptVeil found 1 item');
          await (await control(tab, 'button', 'Cancel')).click();
          await setStored(h, { mode: 'auto' });
        });
      } finally {
        await setStored(h, { mode: 'auto' });
      }
    },
  },
  {
    id: 'card-stand-in-recipient',
    title:
      'ChatGPT: an email card addressed to a stand-in warns that ChatGPT would send it to that address (Connect email); claude.ai documents and Gemini canvases get no such warning',
    phase: 'P9.2',
    run: (h) =>
      eachSite(h, async (tab, site) => {
        if (tab.profile === CHATGPT) {
          await chatWithCard(h, tab, `recipient ${site}`);
          await tab.page.$eval('[data-card]', (el) => {
            el.scrollIntoView({ block: 'center' });
          });
          await control(tab, 'note', 'Stand-in recipient');
          return;
        }
        const email = real(generated.email(`recipient ${site}`));
        await tab.send(`Note the address ${email} for later.`, {
          newChat: true,
        });
        await tab.waitForText([email]);
        await control(
          tab,
          'button',
          'Show this card with real values (view only)',
        );
        assert(
          (await tab.page.$(aria('note', 'Stand-in recipient'))) === null,
          'a warning on a site without email sending',
        );
      }),
  },
];
