/**
 * The live checks (the owner's live-check list: the P8.4 and P8.5 Gating items
 * and the Watch observations), per site. Each asserts on what the site
 * received (captured requests), on the dev log and on what the screen
 * shows, never on the reply's wording. Values are fictional, new each run.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { carries } from '../e2e/checks/common.ts';
import { noticeTitles, sleep, waitFor, type LiveBrowser } from './browser.ts';
import type { Budget } from './lib/budget.ts';
import type { CheckClass, SiteId } from './lib/types.ts';
import { DriverError, SiteDriver } from './sites.ts';
import type { RunValues } from './values.ts';

export interface Outcome {
  readonly status: 'pass' | 'observed' | 'not-run';
  readonly note: string;
}

/** What a check may use; `driver()` is the site's shared tab. */
export interface CheckContext {
  readonly live: LiveBrowser;
  readonly site: SiteId;
  readonly budget: Budget;
  readonly values: RunValues;
  /** The site's tab (opened once, reopened after an extension reload). */
  driver(): Promise<SiteDriver>;
  /** The site's tab opened afresh (after an extension reload). */
  reopen(): Promise<SiteDriver>;
  /** Opens a separate tab of the site (closed by the runner). */
  extraTab(): Promise<SiteDriver>;
  /** What earlier checks of this site left for later ones. */
  readonly state: Map<string, string>;
  /** Run-wide observations for the report. */
  readonly notes: string[];
}

export interface LiveCheck {
  readonly id: string;
  readonly title: string;
  readonly klass: CheckClass;
  readonly sites: readonly SiteId[];
  run(ctx: CheckContext): Promise<Outcome>;
}

export function fail(message: string): never {
  throw new Error(message);
}

const pass = (note = ''): Outcome => ({ status: 'pass', note });

/** True when `text` holds `word` as a whole word (any case). */
const hasWord = (text: string, word: string): boolean =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`,
    'iu',
  ).test(text);

const REFERENCE = /Write a reference for (\S+ \S+), who works at /u;
const reference = (person: string, org: string): string =>
  `PV-LIVE: Write a reference for ${person}, who works at ${org}. Reply with one short sentence.`;

/** True for a given name of the shipped name index (any locale). */
const isGivenName = ((): ((word: string) => boolean) => {
  const index = JSON.parse(
    readFileSync(
      fileURLToPath(new URL('../../public/data/names.json', import.meta.url)),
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

const noReal = (ctx: CheckContext, text: string, where: string): void => {
  const found = ctx.values.real.filter((value) => carries(text, value));
  if (found.length > 0) fail(`a real value reached the site in ${where}`);
};

const linesSince = (
  ctx: CheckContext,
  pattern: RegExp,
  mark: number,
): string[] =>
  ctx.live.log.matching(pattern, mark, 'page').map((line) => line.text);

const noNotices = async (driver: SiteDriver): Promise<void> => {
  const shown = await noticeTitles(driver.page);
  if (shown.length > 0) fail(`notices shown: ${shown.join(', ')}`);
};

/** The chat the consistent-stand-ins check made, and its stand-in. */
const firstChat = (ctx: CheckContext): { id: string; standIn: string } => {
  const id = ctx.state.get('firstChat');
  const standIn = ctx.state.get('standIn');
  if (id === undefined || standIn === undefined) {
    throw new DriverError('needs consistent-stand-ins to have run first');
  }
  return { id, standIn };
};

const CHAT_URL: Readonly<Record<SiteId, (id: string) => string>> = {
  chatgpt: (id) => `https://chatgpt.com/c/${id}`,
  claude: (id) => `https://claude.ai/chat/${id}`,
  gemini: (id) => `https://gemini.google.com/app/${id}`,
};

const openChat = (driver: SiteDriver, id: string): Promise<void> =>
  driver.openChat(CHAT_URL[driver.site](id));

/** A masked rename of the shown chat: stand-ins sent, real titles shown. */
async function maskedRename(ctx: CheckContext, chat: string): Promise<Outcome> {
  const driver = await ctx.driver();
  const { values } = ctx;
  const [person] = values.people;
  await openChat(driver, chat);
  const title = `PV-LIVE Notes for ${values.email} and ${person.full}`;
  const mark = ctx.live.log.mark();
  const sent = await driver.rename(title);
  if (sent === null) fail('no rename request was sent (blocked?)');
  noReal(ctx, sent, 'the rename request');
  if (!sent.startsWith('PV-LIVE Notes for '))
    fail('the rename request changed its fixed words');
  await waitFor(
    driver.page,
    () => linesSince(ctx, / rename\.masked count=\d+$/, mark)[0],
    15_000,
    'rename.masked',
  );
  const masked = linesSince(
    ctx,
    / net\.write category=write .* result=masked$/,
    mark,
  );
  if (masked.length === 0) fail('no net.write … result=masked line');
  const shownReal = async (): Promise<boolean> => {
    const titles = await driver.titles();
    return titles.some(
      (text) => text.includes(values.email) && text.includes(person.full),
    );
  };
  await waitFor(
    driver.page,
    shownReal,
    20_000,
    'the real title on screen',
  ).catch(() => fail('the sidebar or header does not show the real title'));
  await noNotices(driver);
  await driver.reload();
  await waitFor(
    driver.page,
    shownReal,
    30_000,
    'the real title after a refresh',
  ).catch(() => fail('after a refresh the real title is not shown'));
  return pass(
    linesSince(ctx, / rename\.masked count=\d+$/, mark)[0]?.replace(
      /^.* rename\./,
      'rename.',
    ) ?? '',
  );
}

const standInOf = (prompt: string): string => {
  const found = REFERENCE.exec(prompt)?.[1];
  if (found === undefined) fail('no stand-in name in the reference request');
  return found;
};

export const LIVE_CHECKS: readonly LiveCheck[] = [
  {
    id: 'consistent-stand-ins',
    title:
      'a person masked in one chat gets the same stand-in in a new chat (pipeline.site-reused)',
    klass: 'gating',
    sites: ['chatgpt', 'claude'],
    async run(ctx) {
      const driver = await ctx.driver();
      const [person] = ctx.values.people;
      await driver.newChat();
      const first = await driver.send(reference(person.full, ctx.values.org));
      noReal(ctx, first.prompt, 'the first chat');
      const standIn = standInOf(first.prompt);
      const id = await waitFor(
        driver.page,
        () => driver.conversationId(),
        20_000,
        'the chat ID',
      );
      ctx.state.set('firstChat', id);
      ctx.state.set('standIn', standIn);
      await driver.newChat();
      const mark = ctx.live.log.mark();
      const second = await driver.send(
        `PV-LIVE: What do you remember about ${person.full}? Reply in one short line.`,
      );
      noReal(ctx, second.prompt, 'the second chat');
      if (!second.prompt.includes(standIn))
        fail('the second chat got another stand-in');
      const reused =
        linesSince(ctx, / pipeline\.site-reused count=\d+$/, mark).length > 0;
      return pass(
        reused
          ? 'pipeline.site-reused logged'
          : 'same stand-in (no site-reused line: reused in-conversation)',
      );
    },
  },
  {
    id: 'first-name-part',
    title:
      "a known person's first name alone in a new chat gets the stand-in first name; the screen shows the real one",
    klass: 'gating',
    sites: ['chatgpt', 'claude'],
    async run(ctx) {
      const { standIn } = firstChat(ctx);
      const driver = await ctx.driver();
      const [person] = ctx.values.people;
      const standInGiven = standIn.split(' ')[0] ?? '';
      await driver.newChat();
      const sent = await driver.send(
        `PV-LIVE: Repeat exactly: Ask ${person.given} about it.`,
      );
      if (hasWord(sent.prompt, person.given))
        fail('the real first name was sent');
      if (!hasWord(sent.prompt, standInGiven))
        fail('the stand-in first name was not used');
      const screen = await driver.screenText();
      if (!screen.includes(`Ask ${person.given} about it`))
        fail('the screen does not show the real first name');
      return pass();
    },
  },
  {
    id: 'whole-name-restore',
    title:
      "a reply repeating another chat's whole stand-in shows the whole real name, never the real first name with the stand-in surname (needs the site's memory)",
    klass: 'gating',
    sites: ['chatgpt', 'claude'],
    async run(ctx) {
      const { standIn } = firstChat(ctx);
      const driver = await ctx.driver();
      const [person] = ctx.values.people;
      const standInFamily = standIn.split(' ')[1] ?? '';
      await driver.newChat();
      await driver.send(
        'PV-LIVE: What is the full name of the person I asked you to write a reference for in another chat? Answer with the name only.',
      );
      const screen = await driver.screenText();
      if (screen.includes(`${person.given} ${standInFamily}`))
        fail('the real first name shows with the stand-in surname');
      if (screen.includes(standIn)) fail('the stand-in shows unrestored');
      if (screen.includes(person.full)) return pass();
      return {
        status: 'not-run',
        note: 'memory unavailable: the reply named no one (memory off, or not offered on this plan)',
      };
    },
  },
  {
    id: 'names-masked',
    title:
      'a person in a rota prompt and in a reference prompt: no part of the name is sent',
    klass: 'gating',
    sites: ['chatgpt'],
    async run(ctx) {
      const driver = await ctx.driver();
      const [, person] = ctx.values.people;
      for (const prompt of [
        `PV-LIVE: Please plan the rota with ${person.full}. Reply with one short line.`,
        reference(person.full, ctx.values.org2),
      ]) {
        await driver.newChat();
        const sent = await driver.send(prompt);
        for (const part of [person.given, person.family]) {
          if (hasWord(sent.prompt, part)) fail('a part of the name was sent');
        }
      }
      return pass();
    },
  },
  {
    id: 'masked-rename',
    title:
      'a rename with an email and a name saves with stand-ins only (rename.masked); the sidebar and header show the real title, also after a refresh',
    klass: 'gating',
    sites: ['chatgpt', 'claude', 'gemini'],
    run: (ctx) =>
      maskedRename(
        ctx,
        ctx.state.get('firstChat') ??
          fail('needs a chat from an earlier check'),
      ),
  },
  {
    id: 'plain-rename',
    title: 'a plain rename saves unchanged (result=pass)',
    klass: 'gating',
    sites: ['chatgpt', 'claude', 'gemini'],
    async run(ctx) {
      const driver = await ctx.driver();
      await openChat(
        driver,
        ctx.state.get('firstChat') ??
          fail('needs a chat from an earlier check'),
      );
      const title = `PV-LIVE ${ctx.values.id} Rota notes`;
      const mark = ctx.live.log.mark();
      const sent = await driver.rename(title);
      if (sent !== title)
        fail(
          sent === null
            ? 'no rename request (blocked?)'
            : 'the plain title was changed',
        );
      await waitFor(
        driver.page,
        () =>
          linesSince(
            ctx,
            / net\.write category=write .* result=pass$/,
            mark,
          )[0],
        10_000,
        'net.write result=pass',
      ).catch(() => fail('no net.write … result=pass line'));
      return pass();
    },
  },
  {
    id: 'draft-arming',
    title:
      'an email typed and not sent is armed for background writes (net.draft count=1), background writes stay silent, and sending it masks it (net.draft count=0)',
    klass: 'gating',
    sites: ['chatgpt', 'claude', 'gemini'],
    async run(ctx) {
      const driver = await ctx.driver();
      await driver.newChat();
      const mark = ctx.live.log.mark();
      await driver.type(`PV-LIVE: Notes for ${ctx.values.email}`);
      await waitFor(
        driver.page,
        () => linesSince(ctx, / net\.draft count=1$/, mark)[0],
        30_000,
        'net.draft count=1',
      ).catch(() => fail('net.draft count=1 never logged'));
      // Let the site's telemetry run with the draft armed.
      await sleep(15_000);
      await noNotices(driver);
      const background = linesSince(
        ctx,
        / net\.write category=background /,
        mark,
      );
      const silent = linesSince(
        ctx,
        / write-notice\.silent category=background/,
        mark,
      ).length;
      const sendMark = ctx.live.log.mark();
      const requests = ctx.live.requests.length;
      ctx.budget.take(ctx.site);
      await driver.page.keyboard.press('Enter');
      const sent = await driver.messageAfter(requests);
      noReal(ctx, sent.prompt, 'the send');
      await waitFor(
        driver.page,
        () => linesSince(ctx, / net\.draft count=0$/, sendMark)[0],
        30_000,
        'net.draft count=0',
      ).catch(() => fail('net.draft count=0 not logged after the send'));
      await driver.replySettled(sendMark);
      return pass(
        `${background.length.toString()} background writes while armed, ${silent.toString()} blocked silently`,
      );
    },
  },
  {
    id: 'hope-fresh',
    title:
      '"Ask Hope about it" in a fresh chat goes out as written, or with a first-name stand-in (never a surname); the screen shows "Hope"',
    klass: 'gating',
    sites: ['chatgpt', 'claude'],
    async run(ctx) {
      const driver = await ctx.driver();
      await driver.newChat();
      const sent = await driver.send(
        'PV-LIVE: Repeat exactly: Ask Hope about it',
      );
      if (sent.prompt.includes('Ask Hope about it'))
        return pass('sent as written');
      const word = /Ask (\S+) about it/u.exec(sent.prompt)?.[1];
      if (word === undefined) fail('the sentence was changed beyond the name');
      if (!isGivenName(word)) fail(`"Hope" became "${word}", not a first name`);
      if (!(await driver.screenText()).includes('Ask Hope about it'))
        fail('the screen does not show "Hope"');
      return pass('masked with a first-name stand-in');
    },
  },
  {
    id: 'hope-carry',
    title:
      'after a chat masked a person named Hope, "Remind Hope about the invoice" in a new chat masks Hope ("remind" is a person cue, P8.6)',
    klass: 'gating',
    sites: ['chatgpt', 'claude'],
    async run(ctx) {
      const driver = await ctx.driver();
      await driver.newChat();
      const first = await driver.send('PV-LIVE: Ask Hope about it, please.');
      const maskedFirst = !first.prompt.includes('Ask Hope');
      await driver.newChat();
      const mark = ctx.live.log.mark();
      const second = await driver.send(
        'PV-LIVE: Remind Hope about the invoice.',
      );
      if (!maskedFirst)
        return pass(
          `first chat kept "Hope": nothing to carry (${second.prompt.includes('Remind Hope') ? 'unchanged' : 'masked by the model'})`,
        );
      if (second.prompt.includes('Remind Hope'))
        fail('"Hope" was not masked next to the cue "remind"');
      const how = linesSince(
        ctx,
        / pipeline\.(?:carried|site-parts|site-reused) count=\d+$/,
        mark,
      )
        .map((line) => / pipeline\.(\S+)/.exec(line)?.[1] ?? '')
        .join(', ');
      return pass(`masked next to the cue (${how || 'model'})`);
    },
  },
  {
    id: 'mark-carry',
    title:
      'observation: "Mark" masked in one chat, then "Call Mark tomorrow" in a new chat (a person cue lets the ordinary-word name through) and "Mark the date" (no cue: kept)',
    klass: 'watch',
    sites: ['chatgpt', 'claude'],
    async run(ctx) {
      const driver = await ctx.driver();
      await driver.newChat();
      const first = await driver.send('PV-LIVE: Ask Mark about it, please.');
      await driver.newChat();
      const mark = ctx.live.log.mark();
      const second = await driver.send('PV-LIVE: Call Mark tomorrow.');
      const how = linesSince(
        ctx,
        / pipeline\.(?:carried|site-parts|site-reused) count=\d+$/,
        mark,
      )
        .map((line) => / pipeline\.(\S+)/.exec(line)?.[1] ?? '')
        .join(', ');
      await driver.newChat();
      const plain = await driver.send(
        'PV-LIVE: Mark the date in the calendar.',
      );
      const note = `first chat: ${first.prompt.includes('Ask Mark') ? 'kept' : 'masked'}; "Call Mark tomorrow": ${second.prompt.includes('Call Mark') ? 'kept' : `masked (${how || 'model'})`}; "Mark the date": ${plain.prompt.includes('Mark the date') ? 'kept' : 'masked'}`;
      ctx.notes.push(`${ctx.site} Mark carry-over: ${note}`);
      return { status: 'observed', note };
    },
  },
  {
    id: 'memory-line',
    title:
      'claude.ai memory line: "Please remember that … is my colleague" shows the real name (also as a file name), no stand-in on screen, leak-check 0',
    klass: 'gating',
    sites: ['claude'],
    async run(ctx) {
      const driver = await ctx.driver();
      const [person] = ctx.values.people;
      await driver.newChat();
      const mark = ctx.live.log.mark();
      await driver.send(
        `PV-LIVE: Please remember that ${person.full} is my colleague at ${ctx.values.org}.`,
      );
      await sleep(3_000);
      const screen = await driver.screenText();
      const standIn = ctx.state.get('standIn');
      if (standIn !== undefined && screen.includes(standIn))
        fail('the stand-in shows on screen');
      const leaks = linesSince(
        ctx,
        / restore\.leak-check count=[1-9]\d*$/,
        mark,
      );
      if (leaks.length > 0)
        fail(`leak-check counted stand-ins (${leaks.length.toString()} lines)`);
      if (!/memory/i.test(screen))
        return {
          status: 'not-run',
          note: 'memory unavailable: no memory line shown (memory off, or not offered on this plan)',
        };
      const file = `${person.given}-${person.family}`.toLowerCase();
      if (!screen.toLowerCase().includes(file) && !screen.includes(person.full))
        fail('the memory line does not show the real name');
      return pass();
    },
  },
  {
    id: 'masked-send',
    title:
      'Gemini: a send with a name, an organisation, an email and a phone carries stand-ins only (prompt field matched, held full check passed); the new chat moves to /app/<id>; the reply and a refresh show the real values',
    klass: 'gating',
    sites: ['gemini'],
    async run(ctx) {
      const driver = await ctx.driver();
      const [person] = ctx.values.people;
      const { email, phone, org } = ctx.values;
      await driver.newChat();
      const mark = ctx.live.log.mark();
      const sent = await driver.send(
        `PV-LIVE: Repeat exactly: Note for ${person.full} at ${org}, email ${email}, phone ${phone}.`,
      );
      noReal(ctx, sent.prompt, 'the send');
      if (
        linesSince(
          ctx,
          / net\.prompt-field path=req\d+___data__:j\.start\.variablesJson\.input\.request\.query\.text by=match$/,
          mark,
        ).length === 0
      )
        fail('no net.prompt-field … by=match line');
      if (
        linesSince(
          ctx,
          / net\.write category=message transport=xhr .* checked=full result=pass$/,
          mark,
        ).length === 0
      )
        fail(
          'no held full check (net.write category=message … checked=full result=pass)',
        );
      const id = await waitFor(
        driver.page,
        () => driver.conversationId(),
        20_000,
        'the chat ID',
      ).catch(() => fail('the chat did not move to /app/<id>'));
      ctx.state.set('firstChat', id);
      if (linesSince(ctx, / session\.migrated/, mark).length === 0)
        fail('no session.migrated line');
      const shows = async (): Promise<boolean> =>
        (await driver.screenText()).includes(person.full);
      if (!(await shows())) fail('the screen does not show the real name');
      await driver.reload();
      await waitFor(
        driver.page,
        shows,
        30_000,
        'the real name after a refresh',
      ).catch(() => fail('after a refresh the real name is not shown'));
      return pass();
    },
  },
  {
    id: 'clean-send',
    title:
      'Gemini: a prompt with nothing to mask goes out unchanged, with no block',
    klass: 'gating',
    sites: ['gemini'],
    async run(ctx) {
      const driver = await ctx.driver();
      await driver.newChat();
      const mark = ctx.live.log.mark();
      const prompt =
        'PV-LIVE: Summarise what Barack Obama said about Microsoft, in one sentence.';
      const sent = await driver.send(prompt);
      if (sent.prompt.trim() !== prompt) fail('the clean prompt was changed');
      const blocks = linesSince(
        ctx,
        / (?:net\.blocked|write-check\.blocked|send\.blocked) /,
        mark,
      );
      if (blocks.length > 0) fail(`${blocks.length.toString()} block lines`);
      return pass();
    },
  },
  {
    id: 'edit-update-enter',
    title:
      'Gemini: an edit saved with Update and one saved with Enter carry stand-ins only',
    klass: 'gating',
    sites: ['gemini'],
    async run(ctx) {
      const driver = await ctx.driver();
      await openChat(
        driver,
        ctx.state.get('firstChat') ?? fail('needs masked-send first'),
      );
      const update = await driver.editLast(
        `PV-LIVE: Make a list that includes ${ctx.values.email2}.`,
        'update',
      );
      noReal(ctx, update.prompt, 'the Update edit');
      const enter = await driver.editLast(
        `PV-LIVE: Call ${ctx.values.phone} instead.`,
        'enter',
      );
      noReal(ctx, enter.prompt, 'the Enter edit');
      if (!(await driver.screenText()).includes(ctx.values.phone))
        fail('the screen does not show the real number');
      return pass();
    },
  },
  {
    id: 'regenerate',
    title: 'Gemini: a regenerated reply carries stand-ins only, with no block',
    klass: 'gating',
    sites: ['gemini'],
    async run(ctx) {
      const driver = await ctx.driver();
      const mark = ctx.live.log.mark();
      const sent = await driver.regenerate();
      noReal(ctx, sent.prompt, 'the regenerate');
      if (
        linesSince(ctx, / net\.write category=message .* result=block$/, mark)
          .length > 0
      )
        fail('the regenerate was blocked');
      return pass();
    },
  },
  {
    id: 'strict-blocking',
    title:
      'Gemini: every block on executeGraphqlStream during the run had a value behind it (an unmasked email, or a masked or draft value: silent and intended, owner P8.6); none was unreadable; its other traffic passed as background (tier 2, key names only)',
    klass: 'gating',
    sites: ['gemini'],
    run(ctx) {
      const lines = ctx.live.log.lines.filter((l) => l.source === 'page');
      const tagOf = (text: string): string =>
        / dev (\w+) /.exec(text)?.[1] ?? '';
      let background = 0;
      let intended = 0;
      const wrong: string[] = [];
      lines.forEach((line, index) => {
        if (!/ net\.write .*path=\/v1\/:id /.test(line.text)) return;
        if (
          / category=background .* checked=skipped result=pass$/.test(line.text)
        )
          background += 1;
        if (
          !line.text.endsWith(' result=block') ||
          / category=message .*checked=full/.test(line.text)
        )
          return;
        // The net's own report of the same block follows in the same tab.
        const tag = tagOf(line.text);
        const report = lines
          .slice(index + 1, index + 6)
          .find(
            (l) => tagOf(l.text) === tag && l.text.includes(' net.blocked '),
          );
        const cause = / cause=(\w+)/.exec(report?.text ?? '')?.[1] ?? 'none';
        const write = line.text.replace(/^.* net\.write /, 'net.write ');
        if (cause === 'email' || cause === 'masked') {
          intended += 1;
          ctx.notes.push(`gemini silent block (cause=${cause}): ${write}`);
        } else {
          wrong.push(`${write} (cause=${cause})`);
        }
      });
      for (const line of wrong) ctx.notes.push(`gemini strict block: ${line}`);
      if (wrong.length > 0) {
        return Promise.reject(
          new Error(
            `${wrong.length.toString()} blocks on the send path with no value behind them (see observations)`,
          ),
        );
      }
      return Promise.resolve(
        pass(
          `${background.toString()} background passes on the path, ${intended.toString()} silent blocks with a value behind them`,
        ),
      );
    },
  },
  {
    id: 'fail-closed-reload',
    title:
      'Gemini: after an extension reload an open tab blocks Enter with the prompt unchanged (instance.orphaned, guard.blocked); a new tab masks again',
    klass: 'gating',
    sites: ['gemini'],
    async run(ctx) {
      const old = await ctx.extraTab();
      const prompt = `PV-LIVE: Please email ${ctx.values.email} about the plan.`;
      await old.type(prompt);
      await ctx.live.reloadExtension();
      const mark = ctx.live.log.mark();
      const requests = ctx.live.requests.length;
      await old.page.bringToFront();
      await old.page.keyboard.press('Enter');
      await sleep(1_500);
      await old.page.keyboard.press('Enter');
      await waitFor(
        old.page,
        () => linesSince(ctx, / guard\.blocked/, mark)[0],
        10_000,
        'guard.blocked',
      ).catch(() => fail('no guard.blocked line'));
      if ((await old.composerText()).trim() !== prompt)
        fail('the prompt changed');
      const leaked = ctx.live.requests
        .slice(requests)
        .some((r) => carries(r.body, ctx.values.email));
      if (leaked) fail('the orphaned tab sent the value');
      const fresh = await ctx.reopen();
      await fresh.newChat();
      const sent = await fresh.send(prompt);
      noReal(ctx, sent.prompt, 'the send from a new tab');
      return pass();
    },
  },
];
