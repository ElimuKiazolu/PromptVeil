/**
 * FB-1.4 on the ChatGPT, claude.ai and Gemini copies: the user's private
 * topics (AI concept masking). A sentence about a topic is found by a
 * keyword and by meaning (the on-device sentence-embedding model), then
 * masked with the topic's stand-in and restored in the reply, listed in
 * the Review panel, or the send is stopped, as the topic says; the request
 * net stops a write carrying a masked sentence. Topics are fictional.
 */
import { sleep, type Harness, type Tab } from '../support/browser.ts';
import { real } from '../support/values.ts';
import { assert, carries, type Check } from './common.ts';
import { eachSite, settle, xhrWrite } from './p10.ts';
import { control, markName } from './review.ts';

interface Topic {
  label: string;
  description: string;
  keywords: string[];
  examples: string[];
  action: 'mask' | 'warn' | 'block';
  standIn: string;
  profile: string | null;
}

interface Dev {
  addConcept(topic: Topic): Promise<string>;
  removeConcepts(): Promise<number>;
}

async function addTopic(h: Harness, topic: Topic): Promise<void> {
  const worker = await h.worker();
  await worker.evaluate(
    (t) => (Reflect.get(globalThis, 'promptveilDev') as Dev).addConcept(t),
    topic,
  );
  await settle();
}

async function removeTopics(h: Harness): Promise<void> {
  const worker = await h.worker();
  await worker.evaluate(() =>
    (Reflect.get(globalThis, 'promptveilDev') as Dev).removeConcepts(),
  );
  await settle();
}

const HEALTH: Topic = {
  label: 'health',
  description:
    'My own health: medical conditions, symptoms, diagnoses, treatment, medication and appointments with doctors.',
  keywords: ['biopsy'],
  examples: ['My doctor wants me to start a new medication.'],
  action: 'mask',
  standIn: '[a private health matter]',
  profile: null,
};

/** A sentence per site, so each copy's chat holds its own. */
const keywordSentence = (site: string): string =>
  `The biopsy results from ${site} week ${String(site.length)} worry me.`;
const meaningSentence = (site: string): string =>
  `My cardiologist changed my blood pressure pills again after visit ${String(site.length)}.`;

/** Empties the composer the way a person would. */
async function clearEditor(tab: Tab): Promise<void> {
  await tab.front();
  await tab.page.focus(tab.profile.editor);
  await tab.page.keyboard.down('Control');
  await tab.page.keyboard.press('KeyA');
  await tab.page.keyboard.up('Control');
  await tab.page.keyboard.press('Backspace');
  await sleep(300);
}

/** Waits until the status mark says `text`. */
async function waitForMark(tab: Tab, text: string): Promise<void> {
  await tab.page.$eval(tab.profile.editor, (el) => {
    el.scrollIntoView({ block: 'center' });
  });
  for (let waited = 0; waited < 10_000; waited += 100) {
    if ((await markName(tab)) === `PromptVeil: ${text}`) return;
    await sleep(100);
  }
  throw new Error(`the mark does not say "${text}"`);
}

/** True when some node of the page's accessibility tree is named with `text`. */
async function accessibleText(tab: Tab, text: string): Promise<boolean> {
  const tree = await tab.page.accessibility.snapshot({
    interestingOnly: false,
  });
  const walk = (node: typeof tree): boolean =>
    node !== null &&
    (node.name?.includes(text) === true ||
      (node.children ?? []).some((child) => walk(child)));
  return walk(tree);
}

/** Clicks Send protected in the Review panel; the prompt the site received. */
async function sendProtected(tab: Tab, h: Harness): Promise<string> {
  const before = h.site.requests.length;
  await (await control(tab, 'button', 'Send protected')).click();
  for (let waited = 0; waited < 20_000; waited += 100) {
    const request = h.site.requests
      .slice(before)
      .find((r) => tab.profile.isMessageRequest(r));
    if (request !== undefined) return tab.profile.promptOf(request.body);
    await sleep(100);
  }
  throw new Error('no message request');
}

export const conceptChecks: readonly Check[] = [
  {
    id: 'concept-mask',
    title:
      'a private topic masks a sentence found by keyword and one found by meaning with its stand-in, restores both in the reply, and the net stops a write carrying one (all three copies)',
    phase: 'FB-1.4',
    run: async (h) => {
      try {
        await addTopic(h, HEALTH);
        return await eachSite(h, async (tab, site) => {
          const byKeyword = real(keywordSentence(site));
          const byMeaning = real(meaningSentence(site));
          const sent = await tab.send(
            `Please book the meeting room for Friday. ${byKeyword} ${byMeaning} Thanks for the help.`,
            { newChat: true },
          );
          assert(
            !carries(sent.received, byKeyword),
            'the keyword sentence went out',
          );
          assert(
            !carries(sent.received, byMeaning),
            'the meaning sentence went out',
          );
          assert(
            sent.received.includes('[a private health matter]') &&
              sent.received.includes('[a private health matter 2]'),
            'the stand-ins are missing',
          );
          assert(
            sent.received.includes('Please book the meeting room for Friday.'),
            'a sentence about no topic was masked',
          );
          // The copy's reply echoes the prompt: both sentences come back.
          await tab.waitForText([byKeyword, byMeaning]);
          assert(
            (await xhrWrite(tab, `Note: ${byKeyword}`)) === 'blocked',
            'the net let a masked sentence through',
          );
        });
      } finally {
        await removeTopics(h);
      }
    },
  },
  {
    id: 'concept-warn',
    title:
      'a topic set to ask lists its sentence in the Review panel with the topic named; sent as written, the sentence goes out and the email inside it is still masked (all three copies)',
    phase: 'FB-1.4',
    run: async (h) => {
      try {
        await addTopic(h, { ...HEALTH, action: 'warn' });
        return await eachSite(h, async (tab, site) => {
          const email = real(
            `robin.e2e.${site.length.toString()}@ashcombe-mail.test`,
          );
          const sentence = `My biopsy is booked, tell ${email} please.`;
          await tab.newChat();
          await tab.type(`Hello there. ${sentence}`);
          await sleep(400);
          await tab.page.keyboard.press('Enter');
          // The panel opens by itself for the sentence, the topic named.
          const choice = await control(
            tab,
            'combobox',
            'What to do with this private topic',
          );
          // The panel is in a closed shadow root: read its accessibility
          // tree (the row is labelled by its type and reason).
          assert(
            await accessibleText(tab, 'About a topic you protect: health'),
            'the panel does not name the topic',
          );
          await choice.select('release');
          const received = await sendProtected(tab, h);
          assert(
            received.includes('My biopsy is booked'),
            'the sentence sent as written did not go out',
          );
          assert(!carries(received, email), 'the email inside it went out');
        });
      } finally {
        await removeTopics(h);
      }
    },
  },
  {
    id: 'concept-block',
    title:
      'a topic set to stop the message blocks a send about it (nothing reaches the site, the mark says why), and a send about nothing else still goes (all three copies)',
    phase: 'FB-1.4',
    run: async (h) => {
      try {
        await addTopic(h, { ...HEALTH, action: 'block' });
        return await eachSite(h, async (tab, site) => {
          const sentence = real(keywordSentence(site));
          await tab.newChat();
          await tab.sendBlocked(`Quick question. ${sentence}`, 4_000);
          await waitForMark(
            tab,
            'This message is about a topic you chose to block, so nothing was sent. Edit it and send again.',
          );
          await clearEditor(tab);
          const sent = await tab.send('What is a good soup recipe for winter?');
          assert(
            sent.received.includes('soup recipe'),
            'a send about no topic was stopped',
          );
        });
      } finally {
        await removeTopics(h);
      }
    },
  },
];
