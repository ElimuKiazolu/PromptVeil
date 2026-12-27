/**
 * P10.2 on the ChatGPT, claude.ai and Gemini copies: custom terms (always
 * and never, in the send pipeline and the request net), work profiles
 * switched live (with the popup's confirmation and the mark's description),
 * own stand-ins from the options page, the risk meter's High warning, the
 * privacy log (rows, export without real values, show, clear), Mask
 * selected text with "Always mask this", and the encrypted settings backup.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'puppeteer-core';
import {
  CHATGPT,
  sleep,
  waitFor,
  type Harness,
  type Tab,
} from '../support/browser.ts';
import { generated, real } from '../support/values.ts';
import { assert, carries, withTabs, type Check } from './common.ts';
import { eachSite, setStored, settle, stored, xhrWrite } from './p10.ts';
import { control } from './review.ts';

interface Dev {
  addRule(rule: {
    list: 'always_mask' | 'never_mask';
    type: string;
    value: string;
    normalised: string;
    match?: 'word' | 'case';
    profile?: string | null;
  }): Promise<string>;
  removeRules(value: string | null): Promise<number>;
}

async function addRule(
  h: Harness,
  rule: Parameters<Dev['addRule']>[0],
): Promise<void> {
  const worker = await h.worker();
  await worker.evaluate(
    (r) => (Reflect.get(globalThis, 'promptveilDev') as Dev).addRule(r),
    rule,
  );
}

async function removeRules(h: Harness, value: string): Promise<void> {
  const worker = await h.worker();
  await worker.evaluate(
    (v) => (Reflect.get(globalThis, 'promptveilDev') as Dev).removeRules(v),
    value,
  );
}

/** Code names made up for the run, one per site. */
const codeName = (label: string): string =>
  `Project ${['Saltmarsh', 'Quillmere', 'Harrowdene', 'Brackenly', 'Vellacourt'][label.length % 5] ?? 'Saltmarsh'}${String(label.length)}x`;

async function openOptions(h: Harness, page: Page, section: string) {
  await page.goto(`chrome-extension://${h.extensionId()}/options.html`);
  await page.waitForSelector('nav');
  const link = await waitFor(
    () => page.$(`nav ::-p-text(${section})`),
    5_000,
    section,
  );
  await link.click();
  await sleep(300);
}

/** Empties a focused text field the way a person would. */
async function clearField(page: Page, field: { focus(): Promise<void> }) {
  await field.focus();
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
}

async function byLabel(page: Page, role: string, name: string) {
  return waitFor(
    () => page.$(`::-p-aria([name="${name}"][role="${role}"])`),
    5_000,
    `${role} "${name}"`,
  );
}

/** Captures the next file the options page downloads (its text). */
async function captureDownload(page: Page): Promise<void> {
  await page.evaluate(() => {
    const make = URL.createObjectURL.bind(URL);
    Reflect.set(window, '__downloads', []);
    URL.createObjectURL = (blob: Blob | MediaSource): string => {
      if (blob instanceof Blob) {
        void blob.text().then((text) => {
          (Reflect.get(window, '__downloads') as string[]).push(text);
        });
      }
      return make(blob);
    };
  });
}

function lastDownload(page: Page): Promise<string> {
  return waitFor(
    () =>
      page.evaluate(
        () =>
          (Reflect.get(window, '__downloads') as string[] | undefined)?.at(
            -1,
          ) ?? null,
      ),
    5_000,
    'a download',
  );
}

/** The mark's accessible description (the active profile). */
async function markDescription(tab: Tab): Promise<string> {
  await tab.page.$eval(tab.profile.editor, (el) => {
    el.scrollIntoView({ block: 'center' });
  });
  const tree = await tab.page.accessibility.snapshot({
    interestingOnly: false,
  });
  let found = '';
  const walk = (node: typeof tree): void => {
    if (node === null || found !== '') return;
    if (node.role === 'button' && node.name?.startsWith('PromptVeil: ')) {
      found = node.description ?? '';
      return;
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return found;
}

/** Every accessible name and text on the page, joined. */
async function accessibleText(tab: Tab): Promise<string> {
  const tree = await tab.page.accessibility.snapshot({
    interestingOnly: false,
  });
  const parts: string[] = [];
  const walk = (node: typeof tree): void => {
    if (node === null) return;
    if (node.name !== undefined) parts.push(node.name);
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return parts.join('\n');
}

/** Selects `word` inside the composer. */
async function selectInEditor(tab: Tab, word: string): Promise<void> {
  await tab.front();
  const found = await tab.page.$eval(
    tab.profile.editor,
    (editor, target) => {
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.nodeValue?.indexOf(target) ?? -1;
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + target.length);
        const selection = document.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        return true;
      }
      return false;
    },
    word,
  );
  assert(found, 'the word is not in the composer');
}

/** The message request after pressing Enter on what the composer holds. */
async function pressEnter(tab: Tab, h: Harness): Promise<string> {
  const before = h.site.requests.length;
  await tab.front();
  await tab.page.focus(tab.profile.editor);
  await tab.page.keyboard.press('Enter');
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

const WORK = {
  id: 'work-e2e',
  name: 'Work: E2E',
  typePolicies: { EMAIL: 'off' },
} as const;

/** A work profile with Personal's type policies (only its rules differ). */
const LISTS = {
  id: 'work-lists',
  name: 'Work: Lists',
  typePolicies: {},
} as const;

/** The tab's id as the popup's development override reads it. */
async function tabIdOf(h: Harness, host: string): Promise<number> {
  const worker = await h.worker();
  return worker.evaluate(async (name) => {
    const tabs = Reflect.get(
      Reflect.get(globalThis, 'chrome') as object,
      'tabs',
    ) as { query(info: object): Promise<{ id?: number }[]> };
    return (await tabs.query({ url: [`https://${name}/*`] })).at(-1)?.id ?? -1;
  }, host);
}

export const p102Checks: readonly Check[] = [
  {
    id: 'custom-terms',
    title:
      'an always-mask custom term is masked in sends and stopped by the net in a write it was never masked in; a never-mask term leaves an organisation as written (all three copies)',
    phase: 'P10.2',
    run: async (h) => {
      const terms: string[] = [];
      try {
        return await eachSite(h, async (tab, site) => {
          const term = real(codeName(site));
          terms.push(term, 'Ashcombe Freight Ltd');
          await addRule(h, {
            list: 'always_mask',
            type: 'CUSTOM',
            value: term,
            normalised: term,
          });
          await addRule(h, {
            list: 'never_mask',
            type: 'CUSTOM',
            value: 'Ashcombe Freight Ltd',
            normalised: 'Ashcombe Freight Ltd',
          });
          await settle();
          assert(
            (await xhrWrite(tab, `Notes on ${term} budget`)) === 'blocked',
            'the net let an always-mask term through',
          );
          const sent = await tab.send(
            `Draft the ${term} update for Ashcombe Freight Ltd, our partner.`,
            { newChat: true },
          );
          assert(!carries(sent.received, term), 'the custom term went out');
          assert(
            carries(sent.received, 'Ashcombe Freight Ltd'),
            'a never-mask term was masked',
          );
        });
      } finally {
        for (const term of new Set(terms)) await removeRules(h, term);
      }
    },
  },
  {
    id: 'profile-switch-live',
    title:
      'the popup switches a site to a profile that protects less only after confirming; the open tab follows at once (emails off there), the mark names the profile, and switching back masks again (all three copies)',
    phase: 'P10.2',
    run: async (h) => {
      try {
        await setStored(h, { profiles: [WORK] });
        return await eachSite(h, async (tab, site) => {
          const id =
            tab.profile === CHATGPT
              ? 'chatgpt'
              : site === 'claude.ai'
                ? 'claude'
                : 'gemini';
          const worker = await h.worker();
          const tabId = await worker.evaluate(async (host) => {
            const tabs = Reflect.get(
              Reflect.get(globalThis, 'chrome') as object,
              'tabs',
            ) as { query(info: object): Promise<{ id?: number }[]> };
            return (
              (await tabs.query({ url: [`https://${host}/*`] })).at(-1)?.id ??
              -1
            );
          }, tab.profile.host);
          await withTabs(async (track) => {
            const popup = track(await h.browser.newPage());
            await popup.goto(
              `chrome-extension://${h.extensionId()}/popup.html#tab=${tabId.toString()}`,
            );
            const select = await byLabel(
              popup,
              'combobox',
              `Profile on ${site === 'claude.ai' ? 'Claude' : site}`,
            );
            await select.select(WORK.id);
            await sleep(300);
            assert(
              (await stored(h, 'siteProfiles')) === undefined ||
                JSON.stringify(await stored(h, 'siteProfiles')) === '{}',
              'the weaker profile was chosen without asking',
            );
            await (await byLabel(popup, 'button', 'Switch anyway')).click();
            await waitFor(
              async () =>
                (
                  (await stored(h, 'siteProfiles')) as
                    Record<string, string> | undefined
                )?.[id] === WORK.id || null,
              5_000,
              'the profile stored',
            );
          });
          await settle();
          const plain = generated.email(`profile work ${site}`);
          const sent = await tab.send(`Write to ${plain}.`, { newChat: true });
          assert(
            carries(sent.received, plain),
            'the work profile (emails off) did not apply',
          );
          assert(
            (await markDescription(tab)).includes(`Profile: ${WORK.name}`),
            'the mark does not name the profile',
          );
          await setStored(h, { siteProfiles: {} });
          await settle();
          const again = real(generated.email(`profile personal ${site}`));
          const masked = await tab.send(`Write to ${again}.`);
          assert(
            !carries(masked.received, again),
            'not masked back in Personal',
          );
        });
      } finally {
        await setStored(h, { profiles: [], siteProfiles: {} });
      }
    },
  },
  {
    id: 'profile-switch-rules',
    title:
      'a switch to a profile with the same type policies but a never-mask value and without an always-mask term asks first, naming both; the open tab then sends the value as written (all three copies)',
    phase: 'P10.2',
    run: async (h) => {
      const values: string[] = [];
      try {
        await setStored(h, { profiles: [LISTS] });
        return await eachSite(h, async (tab, site) => {
          const id =
            tab.profile === CHATGPT
              ? 'chatgpt'
              : site === 'claude.ai'
                ? 'claude'
                : 'gemini';
          // Sent as written on purpose, so not registered for the audit.
          const released = generated.email(`profile lists ${site}`);
          const term = real(codeName(`lists ${site}`));
          values.push(released, term);
          await addRule(h, {
            list: 'never_mask',
            type: 'EMAIL',
            value: released,
            normalised: released,
            profile: LISTS.id,
          });
          await addRule(h, {
            list: 'always_mask',
            type: 'CUSTOM',
            value: term,
            normalised: term,
            profile: 'personal',
          });
          const tabId = await tabIdOf(h, tab.profile.host);
          await withTabs(async (track) => {
            const popup = track(await h.browser.newPage());
            await popup.goto(
              `chrome-extension://${h.extensionId()}/popup.html#tab=${tabId.toString()}`,
            );
            const select = await byLabel(
              popup,
              'combobox',
              `Profile on ${site === 'claude.ai' ? 'Claude' : site}`,
            );
            await select.select(LISTS.id);
            await sleep(500);
            const chosen = (await stored(h, 'siteProfiles')) as
              Record<string, string> | undefined;
            assert(
              chosen?.[id] !== LISTS.id,
              'a profile that protects less by its lists was chosen without asking',
            );
            await popup.waitForSelector('::-p-text(on your lists)', {
              timeout: 5_000,
            });
            await popup.waitForSelector('::-p-text(custom term)', {
              timeout: 5_000,
            });
            await (await byLabel(popup, 'button', 'Switch anyway')).click();
            await waitFor(
              async () =>
                (
                  (await stored(h, 'siteProfiles')) as
                    Record<string, string> | undefined
                )?.[id] === LISTS.id || null,
              5_000,
              'the profile stored',
            );
          });
          await settle();
          const sent = await tab.send(`Write to ${released}.`, {
            newChat: true,
          });
          assert(
            carries(sent.received, released),
            "the work profile's never-mask value did not apply",
          );
          await setStored(h, { siteProfiles: {} });
          // Leave no rules for the next copy (other checks may add their own).
          await removeRules(h, released);
          await removeRules(h, term);
          await settle();
        });
      } finally {
        await setStored(h, { profiles: [], siteProfiles: {} });
        for (const value of values) await removeRules(h, value);
      }
    },
  },
  {
    id: 'own-stand-in-editor',
    title:
      'an own stand-in added in the options page is refused when unsafe, then saved and used in sends on all three copies; deleting it there stops it',
    phase: 'P10.2',
    run: async (h) => {
      const value = real(generated.email('own editor'));
      const mine = 'own.editor.e2e@example.com';
      try {
        await withTabs(async (track) => {
          const options = track(await h.browser.newPage());
          await openOptions(h, options, 'Your stand-ins');
          await (await byLabel(options, 'textbox', 'Real value')).type(value);
          await (await byLabel(options, 'combobox', 'Kind')).select('EMAIL');
          const standIn = await byLabel(options, 'textbox', 'Your stand-in');
          // A real-looking mailbox is refused.
          await standIn.type('someone@gmail.com');
          await options.waitForSelector('::-p-text(Can’t use this)');
          await clearField(options, standIn);
          await standIn.type(mine);
          await sleep(200);
          await (await byLabel(options, 'button', 'Add stand-in')).click();
          await options.waitForSelector(`::-p-text(${mine})`);
        });
        await settle();
        const result = await eachSite(h, async (tab) => {
          const sent = await tab.send(`Write to ${value} today.`, {
            newChat: true,
          });
          assert(!carries(sent.received, value), 'the real value went out');
          assert(carries(sent.received, mine), 'the own stand-in was not used');
        });
        await withTabs(async (track) => {
          const options = track(await h.browser.newPage());
          await openOptions(h, options, 'Your stand-ins');
          await (await byLabel(options, 'button', `Delete ${value}`)).click();
          await waitFor(
            async () =>
              (await options.$(`::-p-text(${mine})`)) === null || null,
            5_000,
            'the stand-in deleted',
          );
        });
        return result;
      } finally {
        await removeRules(h, value);
      }
    },
  },
  {
    id: 'risk-meter-high',
    title:
      'a message whose details together identify someone opens the panel with the High-risk warning and needs a second click to send; an ordinary one is sent at once (all three copies)',
    phase: 'P10.2',
    run: (h) =>
      eachSite(h, async (tab) => {
        const plain = await tab.send('Summarise this article about tides.', {
          newChat: true,
        });
        assert(
          plain.received.includes('tides'),
          'the ordinary message changed',
        );
        const before = h.site.requests.length;
        await tab.type(
          "I'm a 34-year-old nurse who lives in Leeds and my sister is a teacher.",
        );
        await sleep(500);
        await tab.page.keyboard.press('Enter');
        const send = await control(tab, 'button', 'Send anyway');
        const text = await accessibleText(tab);
        assert(text.includes('Risk: high'), 'no High-risk chip');
        assert(
          text.includes('Together these details could identify you'),
          'no High-risk warning',
        );
        await send.click();
        await control(tab, 'button', 'Click again to send anyway');
        await sleep(500);
        assert(
          !h.site.requests
            .slice(before)
            .some((r) => tab.profile.isMessageRequest(r)),
          'sent on the first click',
        );
        await (
          await control(tab, 'button', 'Click again to send anyway')
        ).click();
        await waitFor(
          () =>
            h.site.requests
              .slice(before)
              .find((r) => tab.profile.isMessageRequest(r)),
          20_000,
          'message request',
        );
      }),
  },
  {
    id: 'privacy-log',
    title:
      'the privacy log lists masked sends of all three copies with stand-ins only, exports CSV and JSON without real values, shows real values on request and clears',
    phase: 'P10.2',
    run: async (h) => {
      const values: string[] = [];
      await eachSite(h, async (tab, site) => {
        const email = real(generated.email(`log ${site}`));
        values.push(email);
        await tab.send(`Write to ${email}.`, { newChat: true });
      });
      await sleep(800);
      await withTabs(async (track) => {
        const options = track(await h.browser.newPage());
        await openOptions(h, options, 'Privacy log');
        await options.waitForSelector('[data-log-row]');
        const page = await options.evaluate(() => document.body.innerText);
        for (const site of ['ChatGPT', 'Claude', 'Gemini']) {
          assert(page.includes(site), `no row for ${site}`);
        }
        assert(
          values.every((value) => !page.includes(value)),
          'the log shows a real value before asking',
        );
        await captureDownload(options);
        await (await byLabel(options, 'button', 'Export CSV')).click();
        const csv = await lastDownload(options);
        await (await byLabel(options, 'button', 'Export JSON')).click();
        const json = await lastDownload(options);
        for (const file of [csv, json]) {
          assert(file.includes('masked'), 'the export has no masked row');
          assert(
            values.every((value) => !file.includes(value)),
            'an export holds a real value',
          );
        }
        await (await byLabel(options, 'button', 'Show real values')).click();
        await waitFor(
          async () => {
            const shown = await options.evaluate(() => document.body.innerText);
            return values.some((value) => shown.includes(value)) || null;
          },
          5_000,
          'the real value shown',
        );
        await (await byLabel(options, 'button', 'Clear log')).click();
        await options.waitForSelector('::-p-text(Nothing logged.)');
      });
      return 'ChatGPT, claude.ai, Gemini';
    },
  },
  {
    id: 'mask-selected',
    title:
      'Alt+Shift+M masks the text selected in the composer at once; "Always mask this" adds it as a custom term, masked in a later chat too (all three copies)',
    phase: 'P10.2',
    run: async (h) => {
      const words: string[] = [];
      try {
        return await eachSite(h, async (tab, site) => {
          const word = real(`Quorvent${String(site.length)}z`);
          words.push(word);
          await tab.newChat();
          await tab.type(`The ${word} launch moves to May.`);
          await sleep(400);
          await selectInEditor(tab, word);
          await tab.page.keyboard.down('Alt');
          await tab.page.keyboard.down('Shift');
          await tab.page.keyboard.press('KeyM');
          await tab.page.keyboard.up('Shift');
          await tab.page.keyboard.up('Alt');
          await waitFor(
            async () => !(await tab.editorText()).includes(word) || null,
            10_000,
            'the selection masked in the composer',
          );
          await control(tab, 'dialog', 'Masked selection');
          await (await control(tab, 'button', 'Always mask this')).click();
          await sleep(800);
          const sent = await pressEnter(tab, h);
          assert(!carries(sent, word), 'the masked selection went out');
          const later = await tab.send(`Any news on ${word}?`, {
            newChat: true,
          });
          assert(!carries(later.received, word), 'the term was not kept');
        });
      } finally {
        for (const word of words) await removeRules(h, word);
      }
    },
  },
  {
    id: 'settings-backup',
    title:
      'the settings backup exports an encrypted file (no setting or term readable), refuses a wrong passphrase, and imports settings and terms back; the restored term is masked on all three copies',
    phase: 'P10.2',
    run: async (h) => {
      const term = real('Project Wrenlow9q');
      const dir = await mkdtemp(join(tmpdir(), 'pv-backup-'));
      const passphrase = 'e2e backup passphrase';
      try {
        await addRule(h, {
          list: 'always_mask',
          type: 'CUSTOM',
          value: term,
          normalised: term,
        });
        await setStored(h, { retentionDays: 7 });
        const file = join(dir, 'settings.pvbackup');
        await withTabs(async (track) => {
          const options = track(await h.browser.newPage());
          await openOptions(h, options, 'Privacy & data');
          await captureDownload(options);
          await (
            await waitFor(
              () => options.$('input[type="password"]'),
              5_000,
              'passphrase',
            )
          ).type(passphrase);
          await (await byLabel(options, 'button', 'Export backup')).click();
          const text = await lastDownload(options);
          assert(!text.includes('Wrenlow'), 'the backup shows a term');
          assert(!text.includes('retentionDays'), 'the backup shows settings');
          await writeFile(file, text);
        });
        await removeRules(h, term);
        await setStored(h, { retentionDays: 30 });
        await withTabs(async (track) => {
          const options = track(await h.browser.newPage());
          await openOptions(h, options, 'Privacy & data');
          const pass = await waitFor(
            () => options.$('input[type="password"]'),
            5_000,
            'passphrase',
          );
          await pass.type('not the passphrase');
          const input = await waitFor(
            () => options.$('input[type="file"]'),
            5_000,
            'file input',
          );
          await input.uploadFile(file);
          await options.waitForSelector('::-p-text(Wrong passphrase)');
          await clearField(options, pass);
          await pass.type(passphrase);
          await input.uploadFile(file);
          await options.waitForSelector(
            '::-p-text(Settings and lists restored.)',
          );
        });
        assert(
          (await stored(h, 'retentionDays')) === 7,
          'the settings were not restored',
        );
        await settle();
        return await eachSite(h, async (tab) => {
          const sent = await tab.send(`Plan the ${term} review.`, {
            newChat: true,
          });
          assert(!carries(sent.received, term), 'the restored term went out');
        });
      } finally {
        await removeRules(h, term);
        await setStored(h, { retentionDays: 30 });
        await rm(dir, { recursive: true, force: true });
      }
    },
  },
];
