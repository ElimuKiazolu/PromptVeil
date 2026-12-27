/**
 * P10.1 on the ChatGPT, claude.ai and Gemini copies: the per-type policies
 * (off, only these values, all except these values) followed by the send
 * pipeline and the request net alike, changed while tabs are open; and the
 * options page and popup writing the settings. Values sent as written by
 * a policy are never registered as real values (the audit would count
 * them).
 */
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

const SITES: readonly { name: string; profile: SiteProfile }[] = [
  { name: 'ChatGPT', profile: CHATGPT },
  { name: 'claude.ai', profile: CLAUDE },
  { name: 'Gemini', profile: GEMINI },
];

export async function eachSite(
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

export async function setStored(h: Harness, values: Record<string, unknown>) {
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

export async function stored(h: Harness, key: string): Promise<unknown> {
  const worker = await h.worker();
  return worker.evaluate(async (name) => {
    const area = Reflect.get(
      Reflect.get(
        Reflect.get(globalThis, 'chrome') as object,
        'storage',
      ) as object,
      'local',
    ) as { get(keys: string[]): Promise<Record<string, unknown>> };
    return (await area.get([name]))[name];
  }, key);
}

interface Dev {
  addRule(rule: {
    list: 'always_mask' | 'never_mask';
    type: string;
    value: string;
    normalised: string;
  }): Promise<string>;
  removeRules(value: string | null): Promise<number>;
}

/** An email rule through the dev helper (the options page's save). */
function addEmailRule(
  h: Harness,
  list: 'always_mask' | 'never_mask',
  email: string,
): Promise<unknown> {
  return h
    .worker()
    .then((worker) =>
      worker.evaluate(
        (rule) =>
          (Reflect.get(globalThis, 'promptveilDev') as Dev).addRule(rule),
        { list, type: 'EMAIL', value: email, normalised: email.toLowerCase() },
      ),
    );
}

function removeRules(h: Harness, value: string): Promise<unknown> {
  return h
    .worker()
    .then((worker) =>
      worker.evaluate(
        (target) =>
          (Reflect.get(globalThis, 'promptveilDev') as Dev).removeRules(target),
        value,
      ),
    );
}

/** An XHR write on the copy (the net's own checks only). */
export function xhrWrite(tab: Tab, text: string) {
  const url =
    tab.profile === CLAUDE
      ? '/api/organizations/org-e2e/notes'
      : tab.profile === GEMINI
        ? '/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery'
        : `/backend-api/conversation/${tab.conversationId() ?? 'none'}`;
  return tab.request({
    transport: 'xhr',
    method: tab.profile === CHATGPT ? 'PATCH' : 'POST',
    url,
    body: JSON.stringify({ note: text }),
  });
}

/** Lets an open tab hear a settings or rules change. */
export const settle = (): Promise<void> => sleep(800);

export const p10Checks: readonly Check[] = [
  {
    id: 'policy-off-live',
    title:
      'a type switched off while the tab is open goes out as written, also a value masked before, with no block in the send or the net; switched back on it is masked again',
    phase: 'P10.1',
    run: async (h) => {
      try {
        return await eachSite(h, async (tab, site) => {
          // Sent as written once the type is off: never registered.
          const before = generated.email(`off before ${site}`);
          const first = await tab.send(`Write to ${before}.`, {
            newChat: true,
          });
          assert(!carries(first.received, before), 'not masked while on');
          await setStored(h, { typePolicies: { EMAIL: 'off' } });
          await settle();
          const plain = generated.email(`off ${site}`);
          const sent = await tab.send(`Copy ${plain} and ${before} in.`);
          assert(
            carries(sent.received, plain),
            'an email was masked while off',
          );
          assert(
            carries(sent.received, before),
            'the value masked before was not let through',
          );
          assert(
            (await xhrWrite(tab, `Notes for ${plain}`)) !== 'blocked',
            'the net still stopped an email of a type that is off',
          );
          await setStored(h, { typePolicies: {} });
          await settle();
          const again = real(generated.email(`on again ${site}`));
          const masked = await tab.send(`Write to ${again}.`);
          assert(!carries(masked.received, again), 'not masked once back on');
        });
      } finally {
        await setStored(h, { typePolicies: {} });
      }
    },
  },
  {
    id: 'policy-only-values',
    title:
      '"mask only these values": the listed email is masked, another goes out as written, and the net agrees (no block)',
    phase: 'P10.1',
    run: async (h) => {
      const listed: string[] = [];
      try {
        return await eachSite(h, async (tab, site) => {
          const mine = real(generated.email(`only listed ${site}`));
          const other = generated.email(`only other ${site}`);
          listed.push(mine);
          await addEmailRule(h, 'always_mask', mine);
          await setStored(h, { typePolicies: { EMAIL: 'only' } });
          await settle();
          const sent = await tab.send(`Write to ${mine} and ${other}.`, {
            newChat: true,
          });
          assert(!carries(sent.received, mine), 'the listed email went out');
          assert(carries(sent.received, other), 'an unlisted email was masked');
          assert(
            (await xhrWrite(tab, `Notes for ${other}`)) !== 'blocked',
            'the net stopped an unlisted email',
          );
          assert(
            (await xhrWrite(tab, `Notes for ${mine}`)) === 'blocked',
            'the net let the listed email through',
          );
        });
      } finally {
        await setStored(h, { typePolicies: {} });
        for (const email of listed) await removeRules(h, email);
      }
    },
  },
  {
    id: 'policy-except-values',
    title:
      '"mask all except these values": the listed email goes out as written, every other is masked, and the net agrees',
    phase: 'P10.1',
    run: async (h) => {
      const listed: string[] = [];
      try {
        return await eachSite(h, async (tab, site) => {
          const spared = generated.email(`except listed ${site}`);
          const other = real(generated.email(`except other ${site}`));
          listed.push(spared);
          await addEmailRule(h, 'never_mask', spared);
          await setStored(h, { typePolicies: { EMAIL: 'except' } });
          await settle();
          const sent = await tab.send(`Write to ${spared} and ${other}.`, {
            newChat: true,
          });
          assert(carries(sent.received, spared), 'the exception was masked');
          assert(!carries(sent.received, other), 'another email went out');
          assert(
            (await xhrWrite(tab, `Notes for ${spared}`)) !== 'blocked',
            'the net stopped the exception',
          );
        });
      } finally {
        await setStored(h, { typePolicies: {} });
        for (const email of listed) await removeRules(h, email);
      }
    },
  },
  {
    id: 'options-and-popup',
    title:
      'the options page sets a type off with a warning and the review mode; the popup pauses the current site for 15 minutes (the open tab follows) and resumes it',
    phase: 'P10.1',
    run: async (h) => {
      try {
        await withTabs(async (track) => {
          const options = track(await h.browser.newPage());
          await options.goto(
            `chrome-extension://${h.extensionId()}/options.html`,
          );
          await options.waitForSelector('nav');
          const section = await waitFor(
            () => options.$('::-p-text(Data types)'),
            5_000,
            'Data types',
          );
          await section.click();
          await options.click('input[name="mode-EMAIL"][value="off"]');
          await waitFor(
            async () =>
              JSON.stringify(await stored(h, 'typePolicies')) ===
                JSON.stringify({ EMAIL: 'off' }) || null,
            5_000,
            'the email policy stored',
          );
          await options.waitForSelector(
            '::-p-text(will go to the AI as written)',
          );
          await options.click('input[name="mode-EMAIL"][value="all"]');
          await (
            await waitFor(
              () => options.$('::-p-text(General)'),
              5_000,
              'General',
            )
          ).click();
          await options.select('select', 'review');
          await waitFor(
            async () => (await stored(h, 'mode')) === 'review' || null,
            5_000,
            'the review mode stored',
          );
          await setStored(h, { mode: 'auto' });

          const site = track(await h.openTab(undefined, CHATGPT));
          const worker = await h.worker();
          const tabId = await worker.evaluate(async () => {
            const tabs = Reflect.get(
              Reflect.get(globalThis, 'chrome') as object,
              'tabs',
            ) as {
              query(info: object): Promise<{ id?: number; url?: string }[]>;
            };
            const found = await tabs.query({ url: ['https://chatgpt.com/*'] });
            return found.at(-1)?.id ?? -1;
          });
          const popup = track(await h.browser.newPage());
          await popup.goto(
            `chrome-extension://${h.extensionId()}/popup.html#tab=${tabId.toString()}`,
          );
          await popup.waitForSelector('::-p-text(Protecting ChatGPT.)');
          await (
            await waitFor(
              () => popup.$('::-p-text(Pause 15 min)'),
              5_000,
              'pause',
            )
          ).click();
          await waitFor(
            async () => {
              const pauses = (await stored(h, 'sitePausedUntil')) as Record<
                string,
                number
              > | null;
              return (pauses?.chatgpt ?? 0) > Date.now() + 10 * 60_000 || null;
            },
            5_000,
            'the pause stored',
          );
          // The open tab follows: its sends go as typed.
          const plain = generated.email('popup paused');
          const sent = await site.send(`Paused note for ${plain}.`);
          assert(carries(sent.received, plain), 'the paused tab masked');
          await popup.bringToFront();
          await (
            await waitFor(
              () => popup.$('::-p-text(Resume now)'),
              5_000,
              'resume',
            )
          ).click();
          await waitFor(
            async () =>
              JSON.stringify(await stored(h, 'sitePausedUntil')) === '{}' ||
              null,
            5_000,
            'the pause removed',
          );
          return undefined;
        });
        return 'options page, popup';
      } finally {
        await setStored(h, {
          typePolicies: {},
          mode: 'auto',
          sitePausedUntil: {},
        });
      }
    },
  },
];
