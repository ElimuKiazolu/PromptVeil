/**
 * P8.4: one real value, one stand-in on a site (the AI's memory lines up
 * across chats), a known person's first name typed alone in another chat,
 * a partial name masked whole, and a person the model reads as an
 * organisation masked as a person; P8.5: a lone first name read as an
 * organisation gets a first-name stand-in, the single-word guard of
 * carry-over, and a whole stand-in from another chat restored whole over
 * a part. Every name is fictional.
 */
import { readFileSync } from 'node:fs';
import { CLAUDE, type Harness } from '../support/browser.ts';
import type { ReplyHandler } from '../support/site.ts';
import { real } from '../support/values.ts';
import {
  assert,
  assertNoReal,
  carries,
  withTabs,
  type Check,
} from './common.ts';

/** True for a given name of the shipped name index (any locale). */
const isGivenName = ((): ((word: string) => boolean) => {
  const index = JSON.parse(
    readFileSync(
      new URL('../../../public/data/names.json', import.meta.url),
      'utf8',
    ),
  ) as { groups: Record<string, string> };
  const given = new Set<string>();
  for (const [masks, names] of Object.entries(index.groups)) {
    const [female, male, neutral] = masks.split(',').map(Number);
    if (female !== 0 || male !== 0 || neutral !== 0) {
      for (const name of names.split('|')) given.add(name);
    }
  }
  return (word) => given.has(word.toLowerCase());
})();

/** The types of the vault's mappings with this stand-in (plain fields). */
export async function storedTypes(
  h: Harness,
  standIn: string,
): Promise<string[]> {
  const worker = await h.worker();
  return worker.evaluate(
    (surrogate: string) =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('promptveil');
        open.onerror = () => {
          reject(new Error('vault open failed'));
        };
        open.onsuccess = () => {
          const db = open.result;
          const index = db
            .transaction('mappings', 'readonly')
            .objectStore('mappings')
            .index('by_surrogate');
          const all = index.getAll(surrogate);
          all.onsuccess = () => {
            const records = all.result as { type?: unknown }[];
            resolve(records.map((record) => String(record.type)));
            db.close();
          };
          all.onerror = () => {
            reject(new Error('vault read failed'));
          };
        };
      }),
    // The index holds the stand-in's normal form (src/core/vault/normalise.ts).
    standIn
      .normalize('NFC')
      .toLowerCase()
      .replace(/[\s./()-]/gu, ''),
  );
}

/** The stand-in that replaced `prefix …, who works at` in a prompt. */
const REFERENCE = /^Write a reference for (\S+ \S+), who works at /u;

export const siteNameChecks: readonly Check[] = [
  {
    id: 'site-consistent-stand-ins',
    title:
      'claude.ai: a person masked in one chat gets the same stand-in in a new chat, and their first name alone gets the stand-in first name (the AI memory lines up)',
    phase: 'P8.4',
    run: (h) =>
      withTabs(async (track) => {
        const person = real('Priya Venkataraman');
        const tab = track(await h.openTab(undefined, CLAUDE));
        const first = await tab.send(
          `Write a reference for ${person}, who works at ${real('Corvane Logistics')}.`,
          { newChat: true },
        );
        assertNoReal(first.received, [person], 'the first chat');
        const standIn = REFERENCE.exec(first.received)?.[1];
        assert(standIn !== undefined, 'no stand-in name in the first chat');
        const mark = h.logs.mark();
        // A new chat: the same person, then the first name alone.
        const second = await tab.send(`What do you remember about ${person}?`, {
          newChat: true,
        });
        assert(
          second.received === `What do you remember about ${standIn}?`,
          'the new chat did not get the same stand-in',
        );
        await h.logs.waitFor(
          / pipeline\.site-reused count=1$/,
          mark,
          10_000,
          'page',
        );
        const third = await tab.send('What do you remember about Priya?', {
          newChat: true,
        });
        // "Priya" alone is checked here, not registered as a real value: the
        // copy's own tool descriptions name a made-up Priya (machine data).
        assert(
          !carries(third.received, 'Priya'),
          'the first name reached the site',
        );
        assert(
          third.received ===
            `What do you remember about ${standIn.split(' ')[0] ?? ''}?`,
          'the first name did not get the stand-in first name',
        );
        return undefined;
      }),
  },
  {
    id: 'name-partial-masked-whole',
    title:
      'a name the model tags only in part ("… with Imogen Thackeray") is masked whole',
    phase: 'P8.4',
    run: (h) =>
      withTabs(async (track) => {
        // Single name words are not registered as real values: an email
        // stand-in's local part can draw the same word ("imogen.…@…"),
        // which the audit would count as a leak. Checked here instead.
        const given = 'Imogen';
        const family = 'Thackeray';
        const tab = track(await h.openTab());
        const sent = await tab.send(
          `Please plan the rota with ${given} ${family}. Question 1: who covers Monday?`,
          { newChat: true },
        );
        assertNoReal(sent.received, [given, family], 'the message');
        return undefined;
      }),
  },
  {
    id: 'name-person-read-as-org',
    title:
      'a person the model reads as an organisation ("Imogen Thackeray, who works at …") is masked as a person: a reply greeting the first name shows the real first name',
    phase: 'P8.4',
    run: (h) => {
      const handler: ReplyHandler = (prompt) => {
        const name = REFERENCE.exec(prompt)?.[1];
        if (name === undefined) return null;
        return {
          text: `Dear ${name.split(' ')[0] ?? ''}, here is the reference.`,
        };
      };
      h.site.replyWith(handler);
      return withTabs(async (track) => {
        const person = real('Imogen Thackeray');
        const tab = track(await h.openTab());
        const sent = await tab.send(
          `Write a reference for ${person}, who works at ${real('Corvane Logistics')}.`,
          { newChat: true },
        );
        assertNoReal(sent.received, [person], 'the message');
        // Only a person's stand-in has name parts that restore alone.
        await tab.waitForText(['Dear Imogen, here is the reference.']);
        return undefined;
      }).finally(() => {
        h.site.replyWith(null);
      });
    },
  },
  {
    id: 'name-first-read-as-org',
    title:
      'claude.ai: a lone first name the model reads as an organisation ("Ask Imogen about it") is masked with a first-name stand-in, and the reply shows the real name',
    phase: 'P8.5',
    run: (h) =>
      withTabs(async (track) => {
        // Not registered as a real value: a lone first name can come up
        // as another value's stand-in, which the audit would count.
        const name = 'Imogen';
        const tab = track(await h.openTab(undefined, CLAUDE));
        const sent = await tab.send(`Ask ${name} about it`, { newChat: true });
        assertNoReal(sent.received, [name], 'the completion request');
        const standIn = /^Ask (\S+) about it$/u.exec(sent.received)?.[1];
        assert(standIn !== undefined, `not one word: ${sent.received}`);
        assert(isGivenName(standIn), `"${standIn}" is not a first name`);
        // The vault stores the type beside the stand-in's normal form.
        const types = await storedTypes(h, standIn);
        assert(
          types.length > 0 && types.every((type) => type === 'PERSON'),
          `stored as ${types.join(', ') || 'nothing'}, not as a person`,
        );
        await tab.waitForText([`Ask ${name} about it`]);
        return `stand-in ${standIn}`;
      }),
  },
  {
    id: 'carry-cue-remind',
    title:
      'claude.ai: after another chat masked a person named Hope, "Remind Hope about the invoice" masks Hope in another chat of the page and in another tab: "remind" is a person cue (P8.6), so carry-over and the site\'s name record take the common word',
    phase: 'P8.6',
    run: (h) =>
      withTabs(async (track) => {
        // Not registered as a real value: an ordinary word on its own.
        const hope = 'Hope';
        const masked = (text: string): boolean =>
          !/(?<![\p{L}\p{N}])Hope(?![\p{L}\p{N}])/u.test(text);
        const tab = track(await h.openTab(undefined, CLAUDE));
        // The model reads this "Hope" as a person (0.93 offline).
        const first = await tab.send(`Ask ${hope} about it, please.`, {
          newChat: true,
        });
        assert(masked(first.received), 'Hope went out in the first chat');
        const prompt = 'Remind Hope about the invoice';
        const mark = h.logs.mark();
        const same = await tab.send(prompt, { newChat: true });
        assert(
          masked(same.received) && same.received.startsWith('Remind '),
          'Hope went out in another chat of the page',
        );
        const other = track(await h.openTab(undefined, CLAUDE));
        const elsewhere = await other.send(prompt);
        assert(
          masked(elsewhere.received) &&
            elsewhere.received.startsWith('Remind '),
          'Hope went out in another tab',
        );
        const path = h.logs
          .matching(
            / pipeline\.(?:site-parts|site-reused|carried) /,
            mark,
            'page',
          )
          .map((line) => line.text.replace(/^.* pipeline\./u, ''));
        return `masked by ${path.join(', ') || 'the model'}`;
      }),
  },
  {
    id: 'carry-cue-common-name',
    title:
      'claude.ai: after a chat masked a person named Mark (an ordinary word), "Call Mark tomorrow." in a new chat of another tab masks it with the same stand-in: a person cue right before the word lets the site\'s name part through the plain-word guard',
    phase: 'P8.6',
    run: (h) =>
      withTabs(async (track) => {
        // Not registered as a real value (see carry-cue-remind).
        const name = 'Mark';
        const first = track(await h.openTab(undefined, CLAUDE));
        const sent = await first.send(`Ask ${name} about it, please.`, {
          newChat: true,
        });
        assertNoReal(sent.received, [name], 'the first chat');
        const standIn = /^Ask (\S+) about it/u.exec(sent.received)?.[1];
        assert(standIn !== undefined, 'no stand-in in the first chat');
        // Another page: carry-over (memory of one page) does not apply,
        // only the site's record of the person.
        const other = track(await h.openTab(undefined, CLAUDE));
        const mark = h.logs.mark();
        // The live run's wording, where the model finds no name itself.
        const second = await other.send(`PV-LIVE: Call ${name} tomorrow.`);
        assertNoReal(second.received, [name], 'the second chat');
        // Stand-ins only (the real name was checked above), so the message
        // may show them: an intermittent failure here needs both.
        const got = /^PV-LIVE: Call (.+) tomorrow\.$/u.exec(
          second.received,
        )?.[1];
        assert(
          got === standIn,
          `the second chat did not use the site stand-in (first chat ${standIn}, second chat ${got ?? 'another shape'}; ${h.logs
            .matching(/ pipeline\./, mark, 'page')
            .map((line) => line.text.replace(/^.* pipeline\./u, ''))
            .join('; ')})`,
        );
        const path = h.logs
          .matching(
            / pipeline\.(?:site-parts|site-reused|carried|dictionary) /,
            mark,
            'page',
          )
          .map((line) => line.text.replace(/^.* pipeline\./u, ''));
        return `masked by ${path.join(', ') || 'the model'}`;
      }),
  },
  {
    id: 'carry-cue-plain-word',
    title:
      'claude.ai: after a chat masked a person named Mark, "Mark the date in the calendar." in another chat goes out as written, in the same page (carry-over across chats) and in another tab (site name parts): no person cue next to it',
    phase: 'P8.6',
    run: (h) =>
      withTabs(async (track) => {
        const name = 'Mark';
        const tab = track(await h.openTab(undefined, CLAUDE));
        const first = await tab.send(`Ask ${name} about it, please.`, {
          newChat: true,
        });
        assertNoReal(first.received, [name], 'the first chat');
        const prompt = 'Mark the date in the calendar.';
        const mark = h.logs.mark();
        const same = await tab.send(prompt, { newChat: true });
        const carried = h.logs.matching(/ pipeline\.carried /, mark, 'page');
        assert(
          same.received === prompt,
          `the plain word was masked in another chat of the page (${carried.length.toString()} carried lines)`,
        );
        const other = track(await h.openTab(undefined, CLAUDE));
        const elsewhere = await other.send(prompt);
        assert(
          elsewhere.received === prompt,
          'the plain word was masked in another tab',
        );
        return undefined;
      }),
  },
  {
    id: 'carry-same-chat-name-part',
    title:
      'claude.ai: inside one chat, after "Mark Ellison" was masked there, "Mark said he\'d come." masks Mark (an ordinary word), and so does "Mark the date in the calendar." (the model finds no name there; an accepted over-mask): inside a chat its own values are carried wherever they appear',
    phase: 'P8.6',
    run: (h) =>
      withTabs(async (track) => {
        const person = real('Mark Ellison');
        // The given name alone is not registered (an ordinary word).
        const given = 'Mark';
        const tab = track(await h.openTab(undefined, CLAUDE));
        const first = await tab.send(
          `Write a reference for ${person}, who works at ${real('Corvane Logistics')}.`,
          { newChat: true },
        );
        assertNoReal(first.received, [person], 'the first message');
        const masked = (text: string): boolean =>
          !/(?<![\p{L}\p{N}])Mark(?![\p{L}\p{N}])/u.test(text);
        const mark = h.logs.mark();
        const second = await tab.send(`${given} said he'd come.`);
        assert(masked(second.received), 'Mark went out in the second message');
        // The model finds no name here: only carry-over inside the chat
        // masks it (owner: over-masking a plain word there is accepted).
        // Which stand-in it gets depends on the site's records.
        const third = await tab.send(`${given} the date in the calendar.`);
        assert(
          masked(third.received) &&
            third.received.endsWith(' the date in the calendar.'),
          'Mark went out where the model finds no name',
        );
        const path = h.logs
          .matching(
            / pipeline\.(?:site-parts|site-reused|carried|dictionary) /,
            mark,
            'page',
          )
          .map((line) => line.text.replace(/^.* pipeline\./u, ''));
        return `masked by ${path.join(', ') || 'the model'}`;
      }),
  },
  {
    id: 'cross-chat-whole-over-part',
    title:
      'claude.ai: a reply repeating another chat\'s whole stand-in ("Hazel Fisher") in a chat where only the first name was sent shows the whole real name, not the real first name with the stand-in surname',
    phase: 'P8.5',
    run: (h) => {
      let remembered: string | null = null;
      const handler: ReplyHandler = (prompt) => {
        const first = REFERENCE.exec(prompt)?.[1];
        if (first !== undefined) {
          remembered = first;
          return { text: 'Here is the reference.' };
        }
        if (prompt.startsWith('What do you remember about') && remembered) {
          return { text: `You told me about ${remembered} before.` };
        }
        return null;
      };
      h.site.replyWith(handler);
      return withTabs(async (track) => {
        const person = real('Priya Venkataraman');
        // The given name alone is not registered as a real value: the
        // claude.ai copy's tool descriptions name a fictional Priya.
        const given = 'Priya';
        const tab = track(await h.openTab(undefined, CLAUDE));
        const sent = await tab.send(
          `Write a reference for ${person}, who works at ${real('Corvane Logistics')}.`,
          { newChat: true },
        );
        assertNoReal(sent.received, [person], 'the first chat');
        assert(remembered !== null, 'no stand-in name in the first chat');
        const whole: string = remembered;
        const family = whole.split(' ')[1] ?? '';
        const mark = h.logs.mark();
        const second = await tab.send(`What do you remember about ${given}?`, {
          newChat: true,
        });
        assertNoReal(second.received, [given], 'the second chat');
        await tab.waitForText([`You told me about ${person} before.`]);
        const text = await tab.page.evaluate(() => document.body.innerText);
        assert(
          !text.includes(`${given} ${family}`),
          'the real first name shows with the stand-in surname',
        );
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
