/**
 * Cross-chat consistency (P7.4): values masked in one chat of a page are
 * masked again in its later chats (carry-over), public names are decided per
 * chat, and a notice says which chat a value was protected in.
 *
 * Every person, organisation and number here is fictional, except the
 * well-known name used to test the public-name rule (never registered as a
 * real value: it is meant to reach the site in the chat that keeps it).
 */
import { waitFor } from '../support/browser.ts';
import { generated, real } from '../support/values.ts';
import {
  assert,
  assertNoReal,
  carries,
  withTabs,
  type Check,
} from './common.ts';

/** Ordinary prompts for the false-positive run: no masked value in them. */
const ORDINARY = [
  'Summarise the main causes of the industrial revolution.',
  'my union rep says the meeting moved to thursday.',
  'The harvest festival starts next week; suggest a menu.',
  'Explain how logistics companies plan delivery routes.',
  'Write a short reference letter template for a former colleague.',
  'What is a good way to learn Portuguese in six months?',
  'Draft a polite reminder about an overdue invoice.',
  'List five indoor plants that cope with low light.',
  'How do I convert a CSV file to JSON in Python?',
  'Give me a packing list for a weekend in Leeds.',
  'the reference desk at the library closes at five.',
  'Compare the climates of Lisbon and Madrid in spring.',
  'Suggest names for a book club that reads science fiction.',
  'What does a union contract usually cover?',
  'Write a haiku about autumn rain.',
  'Explain the difference between weather and climate.',
  'How should a charity report its annual accounts?',
  'Plan a three-day trip to the Lake District.',
  'my colleague will send the slides tomorrow.',
  'Recommend a beginner recipe with lentils.',
] as const;

export const carryChecks: readonly Check[] = [
  {
    id: 'carry-public-name-per-chat',
    title:
      'a public name masked in one chat ("my colleague") is sent as written in a later chat that keeps it, without a block',
    phase: 'P7.4',
    run: (h) =>
      withTabs(async (track) => {
        const tab = track(await h.openTab());
        const first = await tab.send(
          'Please reply to my colleague Barack Obama about the invoice.',
          { newChat: true },
        );
        assert(
          !carries(first.received, 'Barack Obama'),
          'the private use was sent unmasked',
        );
        const mark = h.logs.mark();
        const second = await tab.send(
          'Summarise what Barack Obama said about Microsoft.',
          { newChat: true },
        );
        assert(
          second.received.startsWith('Summarise what Barack Obama said'),
          'the public name was masked in the chat that keeps it',
        );
        await h.logs.waitFor(/ pipeline\.kept count=2$/, mark, 10_000, 'page');
        return undefined;
      }),
  },
  {
    id: 'carry-private-values',
    title:
      'a person and an organisation masked in one chat are masked in a later chat of the page, also in lower case where the model misses them',
    phase: 'P7.4',
    run: (h) =>
      withTabs(async (track) => {
        const person = real('Imogen Thackeray');
        const org = real('Corvane Logistics');
        const tab = track(await h.openTab());
        const first = await tab.send(
          `Write a reference for ${person}, who works at ${org}.`,
          { newChat: true },
        );
        assertNoReal(first.received, [person, org], 'the first message');
        const mark = h.logs.mark();
        const later = await tab.send(
          `did ${org.toLowerCase()} reply? ask ${person.toLowerCase()} too.`,
          { newChat: true },
        );
        assertNoReal(later.received, [person, org], 'the later message');
        await h.logs.waitFor(
          / pipeline\.carried count=\d+$/,
          mark,
          10_000,
          'page',
        );
        return undefined;
      }),
  },
  {
    id: 'carry-notice-wording',
    title:
      'a stopped write names the chat: "earlier in this chat" in the same chat, "in another chat in this tab" after a new chat',
    phase: 'P7.4',
    run: (h) =>
      withTabs(async (track) => {
        const phone = real(generated.ukMobile('carry notice'));
        const tab = track(await h.openTab());
        await tab.send(`Call me on ${phone} after lunch.`, { newChat: true });
        const notice = async (expected: string) => {
          const found = await waitFor(
            async () =>
              (await tab.notices()).find((n) => n.title === 'Not saved') ??
              null,
            10_000,
            'notice "Not saved"',
          );
          assert(
            found.text.includes(expected),
            `unexpected notice text: ${found.text}`,
          );
        };
        assert(
          // A rename body the net does not rewrite (an extra field): such a
          // write is still stopped, with the notice (P8.4 masks pinned
          // renames instead).
          (await tab.rename(`Call ${phone}`, { shape: 'unpinned' })) ===
            'failed',
          'the rename in the same chat was saved',
        );
        await notice(
          'Something you typed has 1 phone number you protected earlier in this chat.',
        );
        await tab.send('Hello again, a new chat.', { newChat: true });
        assert(
          (await tab.rename(`Call ${phone} today`, { shape: 'unpinned' })) ===
            'failed',
          'the rename in another chat was saved',
        );
        await notice(
          'Something you typed has 1 phone number you protected in another chat in this tab.',
        );
        return undefined;
      }),
  },
  {
    id: 'carry-ordinary-text',
    title:
      'after values are masked in one chat, 20 later chats of ordinary text carry nothing over and none is blocked (false-positive run)',
    phase: 'P7.4',
    run: (h) =>
      withTabs(async (track) => {
        const person = real('Talia Okonkwo');
        const org = real('Stellmark Foods');
        const single = real('Thistlewood');
        const tab = track(await h.openTab());
        await tab.send(
          `My colleague ${person} at ${org} volunteers for ${single}, a charity in Leeds.`,
          { newChat: true },
        );
        const mark = h.logs.mark();
        let changed = 0;
        for (const prompt of ORDINARY) {
          const sent = await tab.send(prompt, { newChat: true });
          if (sent.received !== prompt) changed += 1;
        }
        const carried = h.logs
          .matching(/ pipeline\.carried count=(\d+)$/, mark, 'page')
          .reduce(
            (sum, line) =>
              sum + Number(/count=(\d+)$/.exec(line.text)?.[1] ?? 0),
            0,
          );
        const blocked = h.logs.matching(/ send\.blocked /, mark, 'page').length;
        assert(carried === 0, `${carried.toString()} spans carried over`);
        assert(blocked === 0, `${blocked.toString()} sends blocked`);
        return `20 chats: carried 0, blocked 0, prompts changed by other detection ${changed.toString()}`;
      }),
  },
];
