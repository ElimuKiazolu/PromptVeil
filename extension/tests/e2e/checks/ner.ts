/**
 * Names, organisations and addresses (P7.2): the on-device model in the
 * offscreen document, detection while typing, public names, NER in the
 * write check, and fail-closed sends when the model fails.
 *
 * Every person, organisation and address here is fictional, except the
 * well-known names used to test the public-name rule (never registered as
 * real values: they are meant to reach the site).
 */
import { sleep, waitFor, type Harness, type Tab } from '../support/browser.ts';
import type { ReplyHandler } from '../support/site.ts';
import { real } from '../support/values.ts';
import {
  assert,
  assertNoReal,
  carries,
  stats,
  withTabs,
  type Check,
} from './common.ts';
import { chatWithCard } from './writes.ts';

async function withReplies<T>(
  h: Harness,
  handler: ReplyHandler,
  body: () => Promise<T>,
): Promise<T> {
  h.site.replyWith(handler);
  try {
    return await body();
  } finally {
    h.site.replyWith(null);
  }
}

/** Sets or clears the dev-only forced NER failure in the service worker. */
async function nerFail(h: Harness, code: string | null): Promise<void> {
  const worker = await h.worker();
  await worker.evaluate((value) => {
    const dev = Reflect.get(globalThis, 'promptveilDev') as {
      nerFail(code: string | null): void;
    };
    dev.nerFail(value);
  }, code);
}

/**
 * Types `prompt` and presses Enter at once (no typing pause, so the draft
 * was not analysed before Send); resolves with the message text received.
 */
async function sendWithoutPause(tab: Tab, h: Harness, prompt: string) {
  const before = h.site.requests.length;
  await tab.type(prompt);
  const started = Date.now();
  await tab.page.keyboard.press('Enter');
  for (;;) {
    const request = h.site.requests
      .slice(before)
      .find(
        (r) => r.method === 'POST' && r.url === '/backend-api/f/conversation',
      );
    if (request !== undefined)
      return { body: request.body, ms: request.at - started };
    if (Date.now() - started > 20_000) throw new Error('no message request');
    await sleep(20);
  }
}

/** Fictional people, one per timed send (the model tags each as a person). */
const TYPED_NAMES = [
  'Olusegun Fairweather',
  'Anneliese Okafor',
  'Dmitri Hollingsworth',
  'Ingrid Pemberly',
  'Halvard Quennell',
  'Beatrix Lindqvist',
  'Tomasz Wexley',
  'Niamh Oyelaran',
  'Mireille Atherton',
  'Tobias Ravensworth',
];
const UNTYPED_NAMES = [
  'Kwame Ashdown',
  'Rafael Thornbury',
  'Lucinda Ferraby',
  'Hana Westerly',
  'Marisol Quennell',
  'Greta Holloway',
  'Felix Brandauer',
  'Amara Lindgren',
  'Jonas Albrecht',
  'Elena Marchetti',
];

const REFERENCE = /^Write a reference for (.+?), who works at (.+?), (\d.+)\.$/;

export const nerChecks: readonly Check[] = [
  {
    id: 'ner-names-masked',
    title:
      'a person, an organisation and an address are masked; the reply shows them back, also a first name alone and a possessive, and after refresh',
    phase: 'P7.2',
    run: (h) => {
      const handler: ReplyHandler = (prompt) => {
        const m = REFERENCE.exec(prompt);
        if (!m) return null;
        const [, person = '', org = '', address = ''] = m;
        const first = person.split(' ')[0] ?? person;
        return {
          text: `Dear ${first}, here is ${person}'s reference. ${org} confirms the address ${address}.`,
        };
      };
      return withReplies(h, handler, () =>
        withTabs(async (track) => {
          const person = real('Priya Venkataraman');
          const org = real('Corvane Logistics');
          const street = real('14 Marston Road');
          const postcode = real('LS6 2QT');
          const tab = track(await h.openTab());
          const mark = h.logs.mark();
          const sent = await tab.send(
            `Write a reference for ${person}, who works at ${org}, ${street}, Leeds ${postcode}.`,
            { newChat: true },
          );
          assertNoReal(
            sent.received,
            [person, org, street, postcode],
            'the message',
          );
          // The city stays (keepCity).
          assert(sent.received.includes('Leeds'), 'the city was replaced');
          await h.logs.waitFor(/ send\.masked /, mark, 10_000, 'page');
          const shown = [
            'Dear Priya,',
            `${person}'s reference`,
            org,
            `${street}, Leeds ${postcode}`,
          ];
          await tab.waitForText(shown);
          await tab.reload();
          await tab.waitForText(shown);
          return undefined;
        }),
      );
    },
  },
  {
    id: 'ner-public-name',
    title:
      'a well-known name is left as written; the same name with "my colleague" is masked',
    phase: 'P7.2',
    run: (h) =>
      withTabs(async (track) => {
        const person = real('Talia Okonkwo');
        const org = real('Stellmark Foods');
        const tab = track(await h.openTab());
        const mark = h.logs.mark();
        const sent = await tab.send(`Barack Obama met ${person} at ${org}.`, {
          newChat: true,
        });
        assert(
          sent.received.startsWith('Barack Obama met '),
          'the public name was masked',
        );
        assertNoReal(sent.received, [person, org], 'the message');
        await h.logs.waitFor(/ pipeline\.kept count=1$/, mark, 10_000, 'page');
        const colleague = await tab.send(
          'Please reply to my colleague Barack Obama about the invoice.',
          { newChat: true },
        );
        assert(
          !carries(colleague.received, 'Barack Obama'),
          'a private use of a public name was sent unmasked',
        );
        return undefined;
      }),
  },
  {
    id: 'ner-write-check',
    title:
      'a name typed into a writing card or a chat rename is blocked, as other values are',
    phase: 'P7.2',
    run: (h) =>
      withTabs(async (track) => {
        const name = real('Ruben Castellanos');
        const tab = track(await h.openTab());
        await chatWithCard(h, tab, 'ner write check');
        const before = h.site.requests.length;
        const mark = h.logs.mark();
        const outcome = await tab.typeInCard(` Ask ${name} to sign.`);
        assert(outcome === 'failed', `the card save was ${outcome}`);
        await h.logs.waitFor(
          / write-check\.blocked category=writing-block kinds=PERSON$/,
          mark,
          10_000,
          'page',
        );
        // A rename body the net does not rewrite (P8.4 masks pinned ones).
        const renamed = await tab.rename(`Notes for ${name}`, {
          shape: 'unpinned',
        });
        assert(renamed === 'failed', `the rename was ${renamed}`);
        assert(
          !h.site.requests.slice(before).some((r) => carries(r.body, name)),
          'the name reached the site',
        );
        return undefined;
      }),
  },
  {
    id: 'ner-failure-blocks',
    title:
      'when the model fails, a send with text is blocked with the prompt unchanged; it goes through once the model works',
    phase: 'P7.2',
    run: (h) =>
      withTabs(async (track) => {
        const name = real('Desmond Achterberg');
        const tab = track(await h.openTab());
        await tab.newChat();
        await nerFail(h, 'timeout');
        const prompt = `Thanks to ${name} for the draft.`;
        try {
          const mark = h.logs.mark();
          await tab.sendBlocked(prompt, 3_000);
          assert((await tab.editorText()) === prompt, 'the prompt changed');
          await h.logs.waitFor(/ ner\.failed timeout$/, mark, 5_000, 'page');
          await h.logs.waitFor(/ send\.blocked /, mark, 5_000, 'page');
        } finally {
          await nerFail(h, null);
        }
        // The same draft, sent again once the model answers.
        const before = h.site.requests.length;
        await tab.front();
        await tab.page.keyboard.press('Enter');
        const sent = await (async () => {
          for (let i = 0; i < 200; i += 1) {
            const request = h.site.requests
              .slice(before)
              .find(
                (r) =>
                  r.method === 'POST' &&
                  r.url === '/backend-api/f/conversation',
              );
            if (request !== undefined) return request.body;
            await sleep(50);
          }
          throw new Error('no message request after the model recovered');
        })();
        assertNoReal(sent, [name], 'the message');
        return undefined;
      }),
  },
  {
    id: 'ner-typing-cache',
    title:
      'a Send after a typing pause uses the model results found while typing (timings: pause, warm and cold Send)',
    phase: 'P7.2',
    run: (h) =>
      withTabs(async (track) => {
        const tab = track(await h.openTab());
        const pause: number[] = [];
        const warm: number[] = [];
        const cold: number[] = [];
        const coldNer: number[] = [];
        // Loads the model first (the cold load is not what this measures).
        await tab.send('Please summarise the audit notes for me.', {
          newChat: true,
        });
        for (const name of TYPED_NAMES) {
          // A different name every round: nothing is cached from before.
          const person = real(name);
          const prompt = `Please summarise the notes ${person} sent about the audit, and list the open questions for next week.`;
          const mark = h.logs.mark();
          const sent = await tab.send(prompt, { newChat: true });
          assertNoReal(sent.received, [person], 'the message');
          const lines = h.logs.since(mark, 'page').map((line) => line.text);
          const intercepted = lines.findIndex((l) =>
            l.endsWith(' send.intercepted'),
          );
          const masked = lines.findIndex((l) => l.includes(' send.masked '));
          assert(
            intercepted !== -1 && masked > intercepted,
            'send lines missing',
          );
          const typing = lines
            .slice(0, intercepted)
            .filter((l) => l.includes(' ner.batch '));
          assert(typing.length > 0, 'the model did not run while typing');
          assert(
            !lines
              .slice(intercepted, masked)
              .some((l) => l.includes(' ner.batch ')),
            'the Send ran the model again',
          );
          pause.push(
            ...typing.map((l) => Number(/ ms=([\d.]+)/.exec(l)?.[1] ?? NaN)),
          );
          warm.push(
            Number(/ total=([\d.]+)/.exec(lines[masked] ?? '')?.[1] ?? NaN),
          );
        }
        for (const name of UNTYPED_NAMES) {
          const person = real(name);
          const prompt = `Please summarise the notes ${person} sent about the audit, and list the open questions for next week.`;
          await tab.newChat();
          const mark = h.logs.mark();
          const sent = await sendWithoutPause(tab, h, prompt);
          // The new chat's ID arrives after the first send; wait for it so
          // it cannot land on the next round's chat.
          await waitFor(() => tab.conversationId(), 10_000, 'conversation id');
          assertNoReal(sent.body, [person], 'the message');
          const done = await h.logs.waitFor(
            / send\.masked /,
            mark,
            10_000,
            'page',
          );
          cold.push(Number(/ total=([\d.]+)/.exec(done.text)?.[1] ?? NaN));
          const batches = h.logs
            .since(mark, 'page')
            .map((line) => line.text)
            .filter((l) => l.includes(' ner.batch '));
          coldNer.push(
            Number(/ ms=([\d.]+)/.exec(batches[0] ?? '')?.[1] ?? NaN),
          );
          await tab.waitForText([person]);
        }
        return `median/p95 ms: NER at the typing pause ${stats(pause)}, Send with warm cache ${stats(warm)}, Send with cold sentences ${stats(cold)} (its NER ${stats(coldNer)})`;
      }),
  },
];
