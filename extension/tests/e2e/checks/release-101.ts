/**
 * Findings of the owner's re-check of 1.0.0 (31 Dec 2026), fixed in 1.0.1,
 * on the site copies:
 * - claude.ai email drafts get "Show real values" and the note in every
 *   chat: after an in-page move to a new chat, after moving back, after a
 *   reload, and for a draft that names someone by first name only, with
 *   no recipient field;
 * - the note on a card the site can send sits outside the card, closes
 *   from the keyboard and stays closed for that card;
 * - the privacy log names restored values by their type (a first name is
 *   a name, a card's last four a card) and counts distinct values, not how
 *   often a reply is drawn;
 * - ChatGPT's email card whose recipient line (outside the editor) shows
 *   the real address while the card holds the stand-in gets the
 *   "Stand-in recipient" note, saying so.
 * Every value is fictional.
 */
import type { ElementHandle } from 'puppeteer-core';
import {
  CHATGPT,
  CLAUDE,
  sleep,
  waitFor,
  type Harness,
  type Tab,
} from '../support/browser.ts';
import { generated, real } from '../support/values.ts';
import { assert, withTabs, type Check } from './common.ts';

const aria = (role: string, name: string): string =>
  `::-p-aria([name="${name}"][role="${role}"])`;
const OPEN_DRAFT = aria(
  'button',
  'Show this draft with real values (view only)',
);
const DRAFT_NOTE = aria('note', 'Stand-ins in this draft');

/** Sends `prompt` in a new chat (Send protected if Review opens). */
async function sendInNewChat(
  h: Harness,
  tab: Tab,
  prompt: string,
): Promise<{ received: string; id: string }> {
  await tab.newChat();
  const before = h.site.requests.length;
  await tab.type(prompt);
  await sleep(500);
  await tab.page.keyboard.press('Enter');
  const received = await waitFor(
    async () => {
      const request = h.site.requests
        .slice(before)
        .find((r) => tab.profile.isMessageRequest(r));
      if (request !== undefined) return tab.profile.promptOf(request.body);
      const confirm = await tab.page.$(aria('button', 'Send protected'));
      await confirm?.click();
      return null;
    },
    20_000,
    'message request',
  );
  const id = await waitFor(() => tab.conversationId(), 10_000, 'chat id');
  return { received, id };
}

/** The first word of the stand-in name after `lead` in the prompt sent. */
function firstNameAfter(received: string, lead: RegExp): string {
  const name = lead.exec(received)?.[1];
  assert(name !== undefined, 'no stand-in name in the message');
  const first = name.split(' ')[0];
  assert(first !== undefined && first !== '', 'empty stand-in name');
  return first;
}

/** The text a layer element (closed shadow root) shows. */
async function textOf(handle: ElementHandle | null): Promise<string> {
  return (await handle?.evaluate((el) => el.textContent)) ?? '';
}

/** Neither box covers the other: the note never sits on the card. */
async function assertApart(
  note: ElementHandle,
  card: ElementHandle,
): Promise<void> {
  const box = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
  };
  const a = await note.evaluate(box);
  const b = await card.evaluate(box);
  const apart =
    a.bottom <= b.top ||
    a.top >= b.bottom ||
    a.right <= b.left ||
    a.left >= b.right;
  assert(
    apart,
    `the note (${a.top.toFixed(0)}–${a.bottom.toFixed(0)}) covers the card (${b.top.toFixed(0)}–${b.bottom.toFixed(0)})`,
  );
}

const DRAFT_EMAIL = /^Draft an email to (.+?) \(/u;
const DRAFT_NOTE_TO = /^Draft a note to (.+?) about Friday/u;

/** claude.ai draft replies: first name only, no recipient field. */
function draftReplies(h: Harness): void {
  h.site.replyWith((prompt) => {
    const name =
      DRAFT_EMAIL.exec(prompt)?.[1] ?? DRAFT_NOTE_TO.exec(prompt)?.[1];
    if (name === undefined) return null;
    return {
      text: 'Here is a draft you can send.',
      draft: {
        subject: 'Friday',
        body: `Hi ${name.split(' ')[0] ?? ''},\n\nSee you on Friday.\n\nBest, Sam`,
      },
    };
  });
}

const draftEveryChat: Check = {
  id: 'r101-claude-draft-every-chat',
  title:
    'claude.ai copy: an email draft naming someone by first name only (no recipient field) gets Show real values and the note in a first chat, in a second chat opened in the page, after moving back, and after a reload',
  phase: 'P15',
  run: (h) => {
    draftReplies(h);
    return withTabs(async (track) => {
      const tab = track(await h.openTab(undefined, CLAUDE));
      const first = real('Imogen Thackeray');
      const email = real(generated.email('r101 every chat'));
      const one = await sendInNewChat(
        h,
        tab,
        `Draft an email to ${first} (${email}) inviting them to lunch on Friday.`,
      );
      await tab.waitForText(['Here is a draft you can send.']);
      await tab.page.waitForSelector(OPEN_DRAFT, { timeout: 10_000 });
      // A second chat, opened in the page; its draft names no address.
      const second = real('Priya Venkataraman');
      const two = await sendInNewChat(
        h,
        tab,
        `Draft a note to ${second} about Friday.`,
      );
      const standIn = firstNameAfter(two.received, DRAFT_NOTE_TO);
      assert(!two.received.includes('Priya'), 'the name reached the site');
      await tab.waitForText(['Here is a draft you can send.']);
      const open = await tab.page.waitForSelector(OPEN_DRAFT, {
        timeout: 10_000,
      });
      await tab.page.waitForSelector(DRAFT_NOTE, { timeout: 5_000 });
      // The button follows the card (fixed position, placed every second):
      // activated as a keyboard user would, not at a point that may move.
      assert(open !== null, 'no Show real values button');
      await open.focus();
      await tab.page.keyboard.press('Enter');
      const view = await textOf(
        await tab.page.waitForSelector(
          '::-p-aria([name="The card with real values"])',
          { timeout: 5_000 },
        ),
      );
      assert(view.includes('Hi Priya,'), 'the view lacks the real first name');
      assert(!view.includes(standIn), 'the view still shows the stand-in');
      await tab.page.keyboard.press('Escape');
      // Back to the first chat in the page, then a reload of the second.
      await tab.openConversation(one.id);
      await tab.waitForText(['Here is a draft you can send.']);
      await tab.page.waitForSelector(OPEN_DRAFT, { timeout: 10_000 });
      await tab.openConversation(two.id);
      await tab.reload();
      await tab.waitForText(['Here is a draft you can send.']);
      await tab.page.waitForSelector(OPEN_DRAFT, { timeout: 15_000 });
      await tab.page.waitForSelector(DRAFT_NOTE, { timeout: 5_000 });
      return `stand-in first name ${standIn}`;
    }).finally(() => {
      h.site.replyWith(null);
    });
  },
};

const draftNote: Check = {
  id: 'r101-claude-draft-note',
  title:
    'claude.ai copy: the note on an email draft sits outside the card, closes from the keyboard (its close button has a name), and stays closed when the chat is drawn again',
  phase: 'P15',
  run: (h) => {
    draftReplies(h);
    return withTabs(async (track) => {
      const tab = track(await h.openTab(undefined, CLAUDE));
      const person = real('Imogen Thackeray');
      const email = real(generated.email('r101 note'));
      const { id } = await sendInNewChat(
        h,
        tab,
        `Draft an email to ${person} (${email}) inviting them to lunch on Friday.`,
      );
      await tab.waitForText(['Here is a draft you can send.']);
      const card = await tab.page.waitForSelector(
        '[data-cds="AssistantMessage"] .relative.isolate',
      );
      assert(card !== null, 'no draft card');
      await card.evaluate((el) => {
        el.scrollIntoView({ block: 'center' });
      });
      const note = await tab.page.waitForSelector(DRAFT_NOTE, {
        timeout: 10_000,
      });
      assert(note !== null, 'no note');
      await sleep(1_200);
      await assertApart(note, card);
      const shut = await tab.page.waitForSelector(
        aria('button', 'Close this note'),
        { timeout: 2_000 },
      );
      assert(shut !== null, 'no close button');
      await shut.focus();
      await tab.page.keyboard.press('Enter');
      await waitFor(
        async () => (await tab.page.$(DRAFT_NOTE)) === null,
        3_000,
        'the note to close',
      );
      // The chat drawn again (away and back in the page): still closed,
      // and the view is still offered.
      await tab.newChat();
      await tab.openConversation(id);
      await tab.waitForText(['Here is a draft you can send.']);
      await tab.page.waitForSelector(OPEN_DRAFT, { timeout: 10_000 });
      await sleep(2_500);
      assert(
        (await tab.page.$(DRAFT_NOTE)) === null,
        'the closed note came back',
      );
      return undefined;
    }).finally(() => {
      h.site.replyWith(null);
    });
  },
};

/** The restored rows of the privacy log for the chat `id`. */
async function restoredRows(
  h: Harness,
  id: string,
): Promise<{ counts: Record<string, number>; standIns: string[] }[]> {
  const worker = await h.worker();
  return worker.evaluate(
    (chat: string) =>
      new Promise<{ counts: Record<string, number>; standIns: string[] }[]>(
        (resolve, reject) => {
          const open = indexedDB.open('promptveil');
          open.onerror = () => {
            reject(new Error('vault open failed'));
          };
          open.onsuccess = () => {
            const db = open.result;
            const all = db
              .transaction('log', 'readonly')
              .objectStore('log')
              .getAll();
            all.onsuccess = () => {
              const rows = all.result as {
                action: string;
                conversationId: string | null;
                counts: Record<string, number>;
                standIns: string[];
              }[];
              resolve(
                rows.filter(
                  (row) =>
                    row.action === 'restored' &&
                    row.conversationId?.endsWith(chat) === true,
                ),
              );
              db.close();
            };
            all.onerror = () => {
              reject(new Error('log read failed'));
            };
          };
        },
      ),
    id,
  );
}

const CARD_LEAD =
  /^Check the booking for (.+?) paid with card ([\d -]{15,23}\d)/u;

const logTypes: Check = {
  id: 'r101-log-restored-types',
  title:
    'claude.ai copy: restoring a first name and a card’s last four logs them as a name and a card (never as custom terms), one each, however often the reply is drawn',
  phase: 'P15',
  run: (h) => {
    h.site.replyWith((prompt) => {
      const found = CARD_LEAD.exec(prompt);
      const name = found?.[1];
      const card = found?.[2];
      if (name === undefined || card === undefined) return null;
      const last = card.replace(/\D/gu, '').slice(-4);
      return {
        text: `Hi ${name.split(' ')[0] ?? ''}, the card ending ${last} is booked for Friday.`,
      };
    });
    return withTabs(async (track) => {
      const tab = track(await h.openTab(undefined, CLAUDE));
      const person = real('Imogen Thackeray');
      const card = real('4111 1111 1111 1111');
      const { received, id } = await sendInNewChat(
        h,
        tab,
        `Check the booking for ${person} paid with card ${card} on Friday.`,
      );
      const found = CARD_LEAD.exec(received);
      const name = found?.[1];
      const cardStandIn = found?.[2];
      assert(
        name !== undefined && cardStandIn !== undefined,
        'no stand-ins in the message',
      );
      const firstStandIn = name.split(' ')[0] ?? '';
      await tab.waitForText(['Hi Imogen, the card ending 1111 is booked']);
      // Drawn again: away and back in the page, then a reload.
      await tab.newChat();
      await tab.openConversation(id);
      await tab.waitForText(['Hi Imogen, the card ending 1111 is booked']);
      await tab.reload();
      await tab.waitForText(['Hi Imogen, the card ending 1111 is booked']);
      await sleep(3_000);
      const rows = await restoredRows(h, id);
      const logged = rows.flatMap((row) => row.standIns);
      assert(
        logged.some((s) => s.toLowerCase() === firstStandIn.toLowerCase()),
        `the first name is not logged: ${logged.join(', ')}`,
      );
      const types = rows.flatMap((row) => Object.keys(row.counts));
      assert(
        !types.includes('CUSTOM'),
        `restored values logged as custom terms: ${types.join(', ')}`,
      );
      const total = (type: string): number =>
        rows.reduce((sum, row) => sum + (row.counts[type] ?? 0), 0);
      assert(
        total('PERSON') === 1,
        `names counted ${total('PERSON').toString()}`,
      );
      assert(total('CARD') === 1, `cards counted ${total('CARD').toString()}`);
      return `rows ${rows.length.toString()}: ${types.join(', ')}`;
    }).finally(() => {
      h.site.replyWith(null);
    });
  },
};

const chatgptRecipient: Check = {
  id: 'r101-chatgpt-recipient',
  title:
    'ChatGPT copy: an email card whose recipient line (outside the card text) shows the real address while the card holds the stand-in gets the Stand-in recipient note next to Connect email, saying the line is shown with its real value, outside the card and closable',
  phase: 'P15',
  run: (h) => {
    h.site.replyWith((prompt) => {
      const to = /^Write to (\S+@[\w.-]+\.[a-z]{2,}) about the plan/iu.exec(
        prompt,
      )?.[1];
      if (to === undefined) return null;
      // The card text names no address: only the "To" line holds it.
      return {
        text: 'Here is a draft you can edit.',
        card: { recipient: to, text: 'Dear team, the plan is below. Regards' },
      };
    });
    return withTabs(async (track) => {
      const tab = track(await h.openTab(undefined, CHATGPT));
      const email = real(generated.email('r101 recipient'));
      await tab.send(`Write to ${email} about the plan.`, { newChat: true });
      await tab.page.waitForSelector('[data-card]', { timeout: 10_000 });
      // The line shows the real address (restored for display).
      await tab.waitForText([`To: ${email}`]);
      // The card's whole block: header, "To" line, text and Connect email.
      const cardBlock = await tab.page.$('div:has(> [data-card-to])');
      assert(cardBlock !== null, 'no card block');
      await cardBlock.evaluate((el) => {
        el.scrollIntoView({ block: 'center' });
      });
      const note = await tab.page.waitForSelector(
        aria('note', 'Stand-in recipient'),
        { timeout: 10_000 },
      );
      assert(note !== null, 'no Stand-in recipient note');
      // The view reads the page every second: the note may first be drawn
      // before the line is restored, and its words follow on the next pass.
      const shownReal =
        'The recipient is shown with its real value; the card holds a stand-in';
      let words = '';
      try {
        await waitFor(
          async () => {
            words = await textOf(note);
            return words.includes(shownReal);
          },
          3_000,
          'the note to say the line is shown real',
        );
      } catch (error) {
        throw new Error(
          `the note does not say the line is shown real: ${words}`,
          { cause: error },
        );
      }
      assert(
        words.includes('Connect email'),
        'the note does not name Connect email',
      );
      assert(!words.includes(email), 'the note shows the real address');
      await sleep(1_200);
      await assertApart(note, cardBlock);
      await (
        await tab.page.waitForSelector(aria('button', 'Close this note'))
      )?.click();
      await waitFor(
        async () =>
          (await tab.page.$(aria('note', 'Stand-in recipient'))) === null,
        3_000,
        'the note to close',
      );
      return undefined;
    }).finally(() => {
      h.site.replyWith(null);
    });
  },
};

export const release101Checks: readonly Check[] = [
  draftEveryChat,
  draftNote,
  logTypes,
  chatgptRecipient,
];
