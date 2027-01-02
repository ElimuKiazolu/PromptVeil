/**
 * Addresses written shorter or in another layout restore (P13 finding,
 * fixed in 1.0.2): the copy's reply writes the address's stand-in street
 * line alone (a subject line), the whole stand-in with a comma added and
 * over two lines, and the street without its number; the page must show
 * the real address each time and no stand-in part. On ChatGPT and
 * claude.ai. The address is fictional (an invented street in a real town).
 */
import { CHATGPT, CLAUDE, type SiteProfile } from '../support/browser.ts';
import { real } from '../support/values.ts';
import { assert, carries, withTabs, type Check } from './common.ts';

const REAL = '60 Kestrel Lane, Sheffield S11 1AB';

function check(profile: SiteProfile): Check {
  return {
    id: `address-parts-restore-${profile === CHATGPT ? 'chatgpt' : 'claude'}`,
    title: `${profile === CHATGPT ? 'ChatGPT' : 'claude.ai'}: an address written shorter or in another layout in a reply restores (street line, comma added, line break, street without number)`,
    phase: 'P13',
    run: (h) =>
      withTabs(async (track) => {
        real(REAL);
        // Not "Write to …": the claude.ai copy turns that into an email draft.
        const prompt = `The boiler at ${REAL} has been broken since Monday. What should I tell my landlord?`;
        const seen: { address: string | null } = { address: null };
        h.site.replyWith((received) => {
          const match = /The boiler at (.+?) has been broken/u.exec(received);
          if (match?.[1] === undefined) return null;
          seen.address = match[1];
          const [street = '', rest = ''] = match[1].split(/,\s*/u);
          const [city = '', ...postcode] = rest.split(' ');
          const name = street.replace(/^\d+\s+/u, '');
          return {
            text: `Subject: Broken boiler at ${street}\nThe boiler at ${street}, ${city}, ${postcode.join(' ')} has failed.\n${street},\n${rest}\nEveryone on ${name} knows.`,
          };
        });
        try {
          const tab = track(await h.openTab(undefined, profile));
          const sent = await tab.send(prompt, { newChat: true });
          assert(!carries(sent.received, REAL), 'the address was not masked');
          const standIn = seen.address;
          assert(standIn !== null, 'no address in the message');
          await tab.waitForText([
            'Subject: Broken boiler at 60 Kestrel Lane',
            'The boiler at 60 Kestrel Lane, Sheffield, S11 1AB has failed.',
            'Everyone on Kestrel Lane knows.',
          ]);
          // The conversation as shown; the claude.ai copy's document panel
          // is an editor holding the message as sent, which the extension
          // leaves as the site wrote it (its real-values view is separate).
          const panel = await tab.page.$('#doc-text');
          const panelText =
            (await panel?.evaluate((el) => el.textContent)) ?? '';
          const page = (await tab.text()).replace(panelText, '');
          const [street = '', rest = ''] = standIn.split(/,\s*/u);
          const postcode = rest.split(' ').slice(1).join(' ');
          for (const part of [
            street,
            postcode,
            street.replace(/^\d+\s+/u, ''),
          ]) {
            assert(
              !page.includes(part),
              `stand-in part "${part}" still shown: ${JSON.stringify(page.slice(Math.max(0, page.indexOf(part) - 80), page.indexOf(part) + 80))}`,
            );
          }
        } finally {
          h.site.replyWith(null);
        }
        return undefined;
      }),
  };
}

export const addressRestoreChecks: readonly Check[] = [
  check(CHATGPT),
  check(CLAUDE),
];
