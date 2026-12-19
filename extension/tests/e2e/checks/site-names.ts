/**
 * P8.4: one real value, one stand-in on a site (the AI's memory lines up
 * across chats), a known person's first name typed alone in another chat,
 * a partial name masked whole, and a person the model reads as an
 * organisation masked as a person. Every name is fictional.
 */
import { CLAUDE } from '../support/browser.ts';
import type { ReplyHandler } from '../support/site.ts';
import { real } from '../support/values.ts';
import {
  assert,
  assertNoReal,
  carries,
  withTabs,
  type Check,
} from './common.ts';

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
        const given = real('Imogen');
        const family = real('Thackeray');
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
        await tab.waitForText([
          `Dear ${real('Imogen')}, here is the reference.`,
        ]);
        return undefined;
      }).finally(() => {
        h.site.replyWith(null);
      });
    },
  },
];
