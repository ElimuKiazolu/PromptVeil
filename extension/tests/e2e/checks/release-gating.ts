/**
 * Findings of the owner's release-gating run (31 Dec 2026), on the copies
 * of all three sites:
 * - the onboarding's earlier test prompt, where "Venkataraman" was read as
 *   an organisation and "Priya" as a person apart (claude.ai's draft then
 *   said "Hi Isabella … Wuckert"): the whole name must be one person, so a
 *   reply greeting the stand-in first name shows "Priya";
 * - the onboarding's test prompt now: every value it shows as a stand-in
 *   reaches the site as a stand-in.
 * Every value is fictional (the demo's sources are in src/ui/pages/demo.ts).
 */
import { DEMO_PIECES, TEST_PROMPT } from '../../../src/ui/pages/demo.ts';
import {
  CHATGPT,
  CLAUDE,
  GEMINI,
  sleep,
  type Harness,
  type SiteProfile,
  type Tab,
} from '../support/browser.ts';
import type { ReplyHandler } from '../support/site.ts';
import { generated, real } from '../support/values.ts';
import { assert, assertNoReal, withTabs, type Check } from './common.ts';
import { axTexts, emailIn } from './p92.ts';
import { storedTypes } from './site-names.ts';

/**
 * Sends `prompt` in a new chat as a user would: Enter, then Send protected
 * if the Review panel opens (it does when an item is only "possible").
 * Resolves with the prompt the site received.
 */
async function sendAsUser(
  h: Harness,
  tab: Tab,
  prompt: string,
): Promise<string> {
  await tab.newChat();
  const before = h.site.requests.length;
  await tab.type(prompt);
  await sleep(500);
  await tab.page.keyboard.press('Enter');
  const sent = () =>
    h.site.requests.slice(before).find((r) => tab.profile.isMessageRequest(r));
  const until = Date.now() + 20_000;
  let confirmed = false;
  while (Date.now() < until) {
    const request = sent();
    if (request !== undefined) return tab.profile.promptOf(request.body);
    if (!confirmed) {
      const button = await tab.page.$(
        '::-p-aria([name="Send protected"][role="button"])',
      );
      if (button !== null) {
        await button.click();
        confirmed = true;
      }
    }
    await sleep(200);
  }
  throw new Error('timed out waiting for message request');
}

/**
 * The onboarding prompt of the 1.0.0 candidate, word for word. Its phone
 * number is in Ofcom's drama range: the detector skips it by design, so
 * it is not a real value here.
 */
const GATING_PROMPT = (person: string, email: string): string =>
  `Please draft a short note to ${person} (${email}, +44 20 7946 0958) confirming our meeting on Friday at Corvane Logistics.`;

/** The stand-in that replaced the person in the prompt. */
const NOTE_TO = /^Please draft a short note to (.+?) \(/u;

const SITES: readonly (readonly [string, SiteProfile])[] = [
  ['chatgpt', CHATGPT],
  ['claude', CLAUDE],
  ['gemini', GEMINI],
];

const nameChecks = SITES.map(([id, profile]): Check => ({
  id: `gating-onboarding-name-${id}`,
  title: `${id} copy: the onboarding's "Priya Venkataraman" is masked as one person (one two-word stand-in stored as PERSON), and a reply greeting its first name shows "Hi Priya,"`,
  phase: 'P15',
  run: (h) => {
    const handler: ReplyHandler = (prompt) => {
      const name = NOTE_TO.exec(prompt)?.[1];
      if (name === undefined) return null;
      return {
        text: `Hi ${name.split(' ')[0] ?? ''}, thanks for confirming Friday. Best wishes to ${name}.`,
      };
    };
    h.site.replyWith(handler);
    return withTabs(async (track) => {
      const person = real('Priya Venkataraman');
      const email = real('priya.v@example.com');
      const tab = track(await h.openTab(undefined, profile));
      const received = await sendAsUser(h, tab, GATING_PROMPT(person, email));
      assertNoReal(received, [person, email], 'the message');
      // "Priya" and "Venkataraman" alone are checked here, not registered.
      for (const part of ['Priya', 'Venkataraman']) {
        assert(
          !new RegExp(`\\b${part}\\b`, 'u').test(received),
          `${part} reached the site`,
        );
      }
      const standIn = NOTE_TO.exec(received)?.[1];
      assert(standIn !== undefined, `no stand-in name: ${received}`);
      assert(
        standIn.split(' ').length === 2,
        `not one two-word person: "${standIn}"`,
      );
      const types = await storedTypes(h, standIn);
      assert(
        types.length > 0 && types.every((type) => type === 'PERSON'),
        `"${standIn}" stored as ${types.join(', ') || 'nothing'}, not as one person`,
      );
      await tab.waitForText(['Hi Priya, thanks for confirming Friday.']);
      return `stand-in ${standIn}`;
    }).finally(() => {
      h.site.replyWith(null);
    });
  },
}));

const demoChecks = SITES.map(([id, profile]): Check => ({
  id: `gating-onboarding-demo-${id}`,
  title: `${id} copy: every value the onboarding's test prompt shows as a stand-in reaches the site as a stand-in`,
  phase: 'P15',
  run: (h) =>
    withTabs(async (track) => {
      const values = DEMO_PIECES.flatMap((piece) =>
        piece.real === undefined ? [] : [real(piece.real)],
      );
      const tab = track(await h.openTab(undefined, profile));
      const received = await sendAsUser(h, tab, TEST_PROMPT);
      assertNoReal(received, values, 'the message');
      for (const piece of DEMO_PIECES) {
        if (piece.real === undefined) {
          assert(
            received.includes(piece.text),
            `the text around the values changed: ${received}`,
          );
        }
      }
      return undefined;
    }),
}));

/** The stand-in name that replaced the person in a draft request. */
const DRAFT_TO = /^Draft an email to (.+?) \(/u;

const draftCheck: Check = {
  id: 'gating-claude-email-draft',
  title:
    'claude.ai copy: an email draft holding stand-ins (subject and body fields, "Send via Gmail") offers Show real values with the real name and address, warns that Send via Gmail hands Gmail the stand-ins, and stays unchanged',
  phase: 'P15',
  run: (h) => {
    h.site.replyWith((prompt) => {
      const name = DRAFT_TO.exec(prompt)?.[1];
      if (name === undefined) return null;
      return {
        text: 'Here is a draft you can send.',
        draft: {
          subject: 'Lunch on Friday',
          body: `Hi ${name.split(' ')[0] ?? ''},\n\nWould you like to join me for lunch on Friday? Reply to ${emailIn(prompt)}.\n\nBest, Sam`,
        },
      };
    });
    return withTabs(async (track) => {
      const person = real('Imogen Thackeray');
      const email = real(generated.email('claude draft'));
      const tab = track(await h.openTab(undefined, CLAUDE));
      await sendAsUser(
        h,
        tab,
        `Draft an email to ${person} (${email}) inviting them to lunch on Friday.`,
      );
      await tab.waitForText(['Here is a draft you can send.']);
      const body = 'textarea[data-copy-as-text="true"]';
      await tab.page.waitForSelector(body);
      const before = await tab.page.$eval(body, (el) => el.value);
      assert(
        !before.includes('Imogen') && !before.includes(email),
        'the draft does not hold stand-ins',
      );
      const warning = await tab.page.waitForSelector(
        '::-p-aria([name="Stand-ins in this draft"][role="note"])',
        { timeout: 10_000 },
      );
      assert(warning !== null, 'no warning on the draft');
      const notes = await axTexts(tab, 'note');
      assert(
        notes.some((text) => text.includes('Send via Gmail')),
        `the warning does not name Send via Gmail: ${notes.join(' | ')}`,
      );
      const open = await tab.page.waitForSelector(
        '::-p-aria([name="Show this draft with real values (view only)"][role="button"])',
        { timeout: 10_000 },
      );
      await open?.click();
      // The body is labelled, so its text is read from the element itself.
      const shown = await tab.page.waitForSelector(
        '::-p-aria([name="The card with real values"])',
        { timeout: 5_000 },
      );
      const view = (await shown?.evaluate((el) => el.textContent)) ?? '';
      assert(view.includes('Hi Imogen,'), 'the view lacks the real first name');
      assert(view.includes(email), 'the view lacks the real address');
      assert(
        view.includes('Subject: Lunch on Friday'),
        'no subject in the view',
      );
      await tab.page.keyboard.press('Escape');
      const after = await tab.page.$eval(body, (el) => el.value);
      assert(after === before, 'the draft was changed');
      return undefined;
    }).finally(() => {
      h.site.replyWith(null);
    });
  },
};

export const releaseGatingChecks: readonly Check[] = [
  ...nameChecks,
  ...demoChecks,
  draftCheck,
];
