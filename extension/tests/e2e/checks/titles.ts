/**
 * P8.4 part B: chat titles the site generated from stand-ins (sidebar rows,
 * the chat header, their tooltips and accessible names) and claude.ai's
 * memory line show the real values; chat renames are masked instead of
 * blocked, and a rename body the net cannot rewrite with certainty is still
 * blocked; ChatGPT's /ces/ telemetry passes with tier 2 only. The copies'
 * rows and headers follow the owner's snapshots. Every value is fictional.
 */
import {
  CHATGPT,
  CLAUDE,
  waitFor,
  type Harness,
  type SiteProfile,
  type Tab,
} from '../support/browser.ts';
import type { PageApi } from '../support/page.ts';
import type { ReplyHandler } from '../support/site.ts';
import { generated, real } from '../support/values.ts';
import {
  assert,
  assertNoReal,
  carries,
  unescapeBody,
  withTabs,
  type Check,
} from './common.ts';

/** Holds or releases the dev-only vault stall in the service worker. */
async function vaultStall(h: Harness, on: boolean): Promise<void> {
  const worker = await h.worker();
  await worker.evaluate((value) => {
    const dev = Reflect.get(globalThis, 'promptveilDev') as {
      vaultStall(on: boolean): void;
    };
    dev.vaultStall(value);
  }, on);
}

/** The stand-in name in "Write a reference for <name>, who works at …". */
const REFERENCE = /^Write a reference for (\S+ \S+), who works at /u;

interface ShownTitle {
  /** The visible title text. */
  readonly text: string;
  /** The attributes that repeat it (tooltip, accessible names). */
  readonly labels: readonly string[];
  /** What the site reads back: the link and the row key. */
  readonly href: string | null;
  readonly key: string | null;
}

/** A sidebar row of chat `id` as the page shows it, or null. */
function rowOf(tab: Tab, id: string): Promise<ShownTitle | null> {
  const claude = tab.profile === CLAUDE;
  return tab.page.evaluate(
    (chatId: string, onClaude: boolean): ShownTitle | null => {
      if (onClaude) {
        const row = document.querySelector(`li[data-row-key="chat:${chatId}"]`);
        if (row === null) return null;
        const link = row.querySelector('a[data-row-main-button]');
        return {
          text: link?.textContent ?? '',
          labels: [
            row.getAttribute('data-tip') ?? '',
            row
              .querySelector('button[data-action="row"]')
              ?.getAttribute('aria-label') ?? '',
          ],
          href: link?.getAttribute('href') ?? null,
          key: row.getAttribute('data-row-key'),
        };
      }
      const group = document.querySelector(
        `[data-sidebar-archive-chatgpt-id="${chatId}"]`,
      );
      if (group === null) return null;
      const link = group.querySelector('a[data-interactive-row-link]');
      return {
        text: group.querySelector('[data-thread-title]')?.textContent ?? '',
        labels: [
          group.getAttribute('aria-label') ?? '',
          link?.getAttribute('aria-label') ?? '',
        ],
        href: link?.getAttribute('href') ?? null,
        key: group.getAttribute('data-sidebar-archive-chatgpt-id'),
      };
    },
    id,
    claude,
  );
}

/** The chat header's title as the page shows it, or null. */
function headerOf(tab: Tab): Promise<ShownTitle | null> {
  const claude = tab.profile === CLAUDE;
  return tab.page.evaluate((onClaude: boolean): ShownTitle | null => {
    if (onClaude) {
      const name = document.querySelector(
        '[data-testid="chat-header"] button[data-action="name"]',
      );
      const menu = document.querySelector(
        'button[data-testid="chat-title-menu"]',
      );
      if (name === null || menu === null) return null;
      return {
        text: name.textContent,
        labels: [
          name.getAttribute('aria-label') ?? '',
          menu.getAttribute('data-tip') ?? '',
          menu.getAttribute('aria-label') ?? '',
        ],
        href: null,
        key: null,
      };
    }
    const button = document.querySelector('button[data-chat-title-menu]');
    if (button === null) return null;
    return { text: button.textContent, labels: [], href: null, key: null };
  }, claude);
}

/** True when the title and every label show `real` and not `standIn`. */
function restored(
  shown: ShownTitle | null,
  real_: string,
  standIn: string,
): boolean {
  if (shown === null) return false;
  return [shown.text, ...shown.labels].every(
    (value) => value.includes(real_) && !value.includes(standIn),
  );
}

/** Waits until `read` shows `real_` in place of `standIn` everywhere. */
async function untilRestored(
  read: () => Promise<ShownTitle | null>,
  real_: string,
  standIn: string,
  what: string,
): Promise<ShownTitle> {
  return waitFor(
    async () => {
      const shown = await read();
      return shown !== null && restored(shown, real_, standIn) ? shown : null;
    },
    15_000,
    what,
  );
}

/** Sends a reference for `person` in a new chat; its ID and stand-in. */
async function referenceChat(
  tab: Tab,
  person: string,
): Promise<{ id: string; standIn: string }> {
  const sent = await tab.send(
    `Write a reference for ${person}, who works at ${real('Corvane Logistics')}.`,
    { newChat: true },
  );
  assertNoReal(sent.received, [person], 'the message');
  const standIn = REFERENCE.exec(sent.received)?.[1];
  assert(standIn !== undefined, 'no stand-in name in the message');
  const id = tab.conversationId();
  assert(id !== null, 'no conversation ID');
  return { id, standIn };
}

/** The copies with chat titles and pinned renames. */
const PROFILES: readonly SiteProfile[] = [CHATGPT, CLAUDE];

/** Text ChatGPT's telemetry carries (machine data the detectors misread). */
const TELEMETRY = JSON.stringify({
  events: [
    {
      eventName: 'render',
      user: { custom: { ref: '0121 234 5678' } },
      metadata: {
        session: 'GB82 WEST 1234 5698 7654 32',
        message: 'Layout measured by Jordan Pierce at Northwind Analytics.',
      },
    },
  ],
  statsigMetadata: { sdkType: 'js-client' },
});

export const titleChecks: readonly Check[] = [
  {
    id: 'titles-sidebar-restored',
    title:
      'ChatGPT and claude.ai: a sidebar row whose title the site generated from a stand-in shows the real name in its text, tooltip and accessible names, also after the rows load late or render again; links and row keys stay',
    phase: 'P8.4',
    run: (h) =>
      withTabs(async (track) => {
        const person = real('Priya Venkataraman');
        for (const profile of PROFILES) {
          const tab = track(await h.openTab(undefined, profile));
          const { id, standIn } = await referenceChat(tab, person);
          // Another chat: the row belongs to a chat this one does not hold.
          await tab.newChat();
          const shown = await untilRestored(
            () => rowOf(tab, id),
            person,
            standIn,
            `${profile.host} sidebar row`,
          );
          assert(
            shown.href?.endsWith(id) === true,
            `${profile.host}: the row's link changed`,
          );
          assert(
            shown.key?.includes(id) === true,
            `${profile.host}: the row's key changed`,
          );
          // The site renders the list again (new nodes with the stand-in).
          await tab.page.evaluate(() => {
            (Reflect.get(window, '__pv') as PageApi).rerenderTitles?.();
          });
          await untilRestored(
            () => rowOf(tab, id),
            person,
            standIn,
            `${profile.host} row after a re-render`,
          );
          // The stored title still holds the stand-in (display only).
          const stored = h.site.titles.get(id)?.title ?? '';
          assert(
            carries(stored, standIn) && !carries(stored, person),
            `${profile.host}: the site's title changed`,
          );
        }
        return undefined;
      }),
  },
  {
    id: 'titles-header-restored',
    title:
      'ChatGPT and claude.ai: the chat header shows the real name in the title (claude.ai also in "…, rename chat" and "More options for …")',
    phase: 'P8.4',
    run: (h) =>
      withTabs(async (track) => {
        const person = real('Talia Okonkwo');
        for (const profile of PROFILES) {
          const tab = track(await h.openTab(undefined, profile));
          const { standIn } = await referenceChat(tab, person);
          await untilRestored(
            () => headerOf(tab),
            person,
            standIn,
            `${profile.host} header`,
          );
        }
        return undefined;
      }),
  },
  {
    id: 'titles-name-part-restored',
    title:
      'ChatGPT: a title with only the stand-in first name ("Recalling details about …") shows the real first name while the site knows that part as one person\'s',
    phase: 'P8.4',
    run: (h) => {
      h.site.titleWith((prompt) => {
        const name = REFERENCE.exec(prompt)?.[1];
        return name === undefined
          ? null
          : `Recalling details about ${name.split(' ')[0] ?? ''}`;
      });
      return withTabs(async (track) => {
        const person = real('Desmond Achterberg');
        const tab = track(await h.openTab());
        const { id, standIn } = await referenceChat(tab, person);
        const standInFirst = standIn.split(' ')[0] ?? '';
        // The first name alone is not registered as a real value (an email
        // stand-in may draw it); the whole name is.
        const given = 'Desmond';
        await tab.newChat();
        const shown = await waitFor(
          async () => {
            const row = await rowOf(tab, id);
            return row?.text === `Recalling details about ${given}`
              ? row
              : null;
          },
          15_000,
          'the first name in the row',
        );
        assert(
          shown.labels.every(
            (label) => label.includes(given) && !label.includes(standInFirst),
          ),
          'a label kept the stand-in first name',
        );
        return undefined;
      }).finally(() => {
        h.site.titleWith(null);
      });
    },
  },
  {
    id: 'memory-label-glued',
    title:
      'claude.ai: the memory line ("Updated memory" and a joined file name in sibling spans) shows the real name, also in its title and aria-description',
    phase: 'P8.4',
    run: (h) => {
      const handler: ReplyHandler = (prompt) => {
        const name = REFERENCE.exec(prompt)?.[1];
        if (name === undefined) return null;
        const file = `${name.toLowerCase().replace(' ', '-')}.md`;
        return { text: 'I saved a note about them.', memory: file };
      };
      h.site.replyWith(handler);
      return withTabs(async (track) => {
        const person = real('Priya Venkataraman');
        const tab = track(await h.openTab(undefined, CLAUDE));
        const mark = h.logs.mark();
        await referenceChat(tab, person);
        const file = `${person.toLowerCase().replace(' ', '-')}.md`;
        await waitFor(
          () =>
            tab.page.evaluate((expected: string) => {
              const meta = document.getElementById('memory-meta');
              const toggle = document.querySelector(
                '[data-testid="TurnStatus"] button',
              );
              return (
                meta?.textContent === expected &&
                meta.title === `/people/${expected}` &&
                toggle?.getAttribute('aria-description') ===
                  `/people/${expected}`
              );
            }, file),
          15_000,
          'the memory line restored',
        );
        assert(
          h.logs.matching(/ restore\.leak why=glued/, mark, 'page').length ===
            0,
          'a glued stand-in was left',
        );
        return undefined;
      }).finally(() => {
        h.site.replyWith(null);
      });
    },
  },
  {
    id: 'rename-masked',
    title:
      'ChatGPT and claude.ai: a rename with personal data is masked, not blocked: the site saves the stand-in title, the sidebar and header show the real one; a rename of another chat from the sidebar too',
    phase: 'P8.4',
    run: (h) =>
      withTabs(async (track) => {
        for (const profile of PROFILES) {
          const email = real(generated.email(`rename ${profile.host}`));
          const other = real(generated.email(`rename other ${profile.host}`));
          const tab = track(await h.openTab(undefined, profile));
          await tab.send('Plan the week ahead.', { newChat: true });
          const otherId = tab.conversationId();
          assert(otherId !== null, 'no first conversation');
          await tab.send('Plan the month ahead.', { newChat: true });
          const id = tab.conversationId();
          assert(id !== null, 'no conversation');
          const before = h.site.requests.length;
          const mark = h.logs.mark();
          // The chat shown, with the sidebar control.
          const outcome = await tab.rename(`Notes for ${email}`);
          assert(
            outcome === 'saved',
            `${profile.host}: the rename was ${outcome}`,
          );
          const stored = h.site.titles.get(id)?.title ?? '';
          assert(
            stored.startsWith('Notes for ') && !carries(stored, email),
            `${profile.host}: the site did not save a stand-in title`,
          );
          const standIn = stored.slice('Notes for '.length);
          await untilRestored(
            () => headerOf(tab),
            email,
            standIn,
            `${profile.host} header after the rename`,
          );
          await untilRestored(
            () => rowOf(tab, id),
            email,
            standIn,
            `${profile.host} row after the rename`,
          );
          // Another chat of the site, renamed from this page.
          const renamed = await tab.page.evaluate(
            (chat: string, title: string) =>
              (Reflect.get(window, '__pv') as PageApi).rename?.(chat, title) ??
              Promise.resolve('failed'),
            otherId,
            `Ask ${other}`,
          );
          assert(
            renamed === 'saved',
            `${profile.host}: the other rename was ${renamed}`,
          );
          const otherStored = h.site.titles.get(otherId)?.title ?? '';
          assert(
            otherStored.startsWith('Ask ') && !carries(otherStored, other),
            `${profile.host}: the other chat did not get a stand-in title`,
          );
          await untilRestored(
            () => rowOf(tab, otherId),
            other,
            otherStored.slice('Ask '.length),
            `${profile.host} other row after the rename`,
          );
          for (const request of h.site.requests.slice(before)) {
            assert(
              !carries(unescapeBody(request.body), email) &&
                !carries(unescapeBody(request.body), other),
              `${profile.host}: a real value reached the site`,
            );
          }
          await h.logs.waitFor(
            / rename\.masked count=1$/,
            mark,
            10_000,
            'page',
          );
          await h.logs.waitFor(
            / net\.write category=write transport=fetch .* result=masked$/,
            mark,
            10_000,
            'page',
          );
        }
        return undefined;
      }),
  },
  {
    id: 'rename-stalled-blocked',
    title:
      'ChatGPT and claude.ai: a rename whose masking cannot finish (the vault held) is blocked within its bound, never sent as typed',
    phase: 'P8.4',
    run: (h) =>
      withTabs(async (track) => {
        const notes: string[] = [];
        for (const profile of PROFILES) {
          const email = real(generated.email(`stalled ${profile.host}`));
          const tab = track(await h.openTab(undefined, profile));
          await tab.send('Plan the quarter ahead.', { newChat: true });
          const id = tab.conversationId();
          assert(id !== null, 'no conversation');
          const before = h.site.requests.length;
          const mark = h.logs.mark();
          await vaultStall(h, true);
          const started = Date.now();
          let outcome: string;
          try {
            outcome = await tab.page.evaluate(
              (chat: string, title: string) =>
                (Reflect.get(window, '__pv') as PageApi).rename?.(
                  chat,
                  title,
                ) ?? Promise.resolve('missing'),
              id,
              `Notes for ${email}`,
            );
          } finally {
            await vaultStall(h, false);
          }
          const ms = Date.now() - started;
          assert(
            outcome === 'failed',
            `${profile.host}: the rename was ${outcome}`,
          );
          // The rename's masking bound (30 s) plus the check's own margin.
          assert(
            ms < 40_000,
            `${profile.host}: blocked after ${ms.toString()} ms`,
          );
          assert(
            h.logs.matching(/ rename\.blocked /, mark, 'page').length > 0,
            `${profile.host}: no rename.blocked line`,
          );
          assert(
            !h.site.requests
              .slice(before)
              .some((r) =>
                /\/rename\/?$|chat_conversations\/[^/]+$/.test(r.url),
              ),
            `${profile.host}: the rename reached the site`,
          );
          notes.push(
            `${profile.host} blocked after ${(ms / 1000).toFixed(1)} s`,
          );
        }
        return notes.join('; ');
      }),
  },
  {
    id: 'rename-unparseable-blocked',
    title:
      'ChatGPT and claude.ai: a rename whose body the net cannot rewrite with certainty (spacing it would not write back, an extra field) is still blocked',
    phase: 'P8.4',
    run: (h) =>
      withTabs(async (track) => {
        for (const profile of PROFILES) {
          const email = real(generated.email(`rename raw ${profile.host}`));
          const field = profile === CLAUDE ? 'name' : 'title';
          const tab = track(await h.openTab(undefined, profile));
          await tab.send('Plan the year ahead.', { newChat: true });
          const id = tab.conversationId();
          assert(id !== null, 'no conversation');
          const before = h.site.requests.length;
          for (const body of [
            `{"${field}": "Notes for ${email}"}`,
            JSON.stringify({ [field]: `Notes for ${email}`, source: 'menu' }),
          ]) {
            const outcome = await tab.page.evaluate(
              (chat: string, text: string) =>
                (Reflect.get(window, '__pv') as PageApi).renameRaw?.(
                  chat,
                  text,
                ) ?? Promise.resolve('saved'),
              id,
              body,
            );
            assert(
              outcome === 'failed',
              `${profile.host}: an unparseable rename was ${outcome}`,
            );
          }
          assert(
            !h.site.requests
              .slice(before)
              .some((r) => carries(unescapeBody(r.body), email)),
            `${profile.host}: the email reached the site`,
          );
        }
        return undefined;
      }),
  },
  {
    id: 'chatgpt-telemetry-silent',
    title:
      'ChatGPT: its /ces/ telemetry (Statsig batches, telemetry intake, statsc flush) passes with tier 2 only and silently; a value masked in the tab is still stopped there',
    phase: 'P8.4',
    run: (h) =>
      withTabs(async (track) => {
        const tab = track(await h.openTab());
        const before = h.site.requests.length;
        const mark = h.logs.mark();
        const paths = [
          '/ces/v1/rgstr?k=client-key',
          '/ces/v1/telemetry/intake',
          '/ces/statsc/flush',
        ];
        for (const url of paths) {
          const outcome = await tab.request({
            transport: 'fetch',
            method: 'POST',
            url,
            body: TELEMETRY,
          });
          assert(outcome === 'sent', `${url} was ${outcome}`);
        }
        const reached = h.site.requests
          .slice(before)
          .map((r) => new URL(r.url, 'https://chatgpt.com').pathname);
        for (const url of paths) {
          const path = new URL(url, 'https://chatgpt.com').pathname;
          assert(reached.includes(path), `${path} did not reach the site`);
        }
        const background = h.logs
          .since(mark, 'page')
          .map((line) => line.text)
          .filter((line) =>
            / net\.write category=background .* checked=skipped result=pass$/.test(
              line,
            ),
          );
        assert(
          background.length === 3,
          `${background.length.toString()} of 3 background lines`,
        );
        assert(
          h.logs.matching(
            / (write-check\.blocked|net\.verified) /,
            mark,
            'page',
          ).length === 0,
          'the telemetry went through the full check',
        );
        // Tier 2 still applies: a phone masked in this tab is stopped.
        const phone = real(generated.ukMobile('ces tier 2'));
        await tab.send(`Call me on ${phone} later.`, { newChat: true });
        const blocked = await tab.request({
          transport: 'fetch',
          method: 'POST',
          url: '/ces/v1/rgstr',
          body: JSON.stringify({ events: [{ metadata: { phone } }] }),
        });
        assert(
          blocked === 'blocked',
          `the batch with a masked phone was ${blocked}`,
        );
        const shown = (await tab.notices()).filter(
          (notice) => notice.title !== '(status)',
        );
        assert(shown.length === 0, 'a notice was shown');
        return undefined;
      }),
  },
];
