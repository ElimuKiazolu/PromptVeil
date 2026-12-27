/**
 * Assisted live checks (development builds; owner, P8.6): for sites that
 * challenge automation, the person sends each step's text by hand in a
 * normal Chrome with the devlogs build, and the extension checks every
 * step from what it saw itself: its dev-log lines, the text it sent, the
 * titles masked renames carried, the leak audit of its own net wrappers
 * and yes/no answers about the text on screen. Pure: the panel collects
 * the events and asks these checks for a verdict.
 *
 * The checks mirror the automated harness (tests/live/checks.ts) for
 * ChatGPT and claude.ai.
 */
import { compactForm } from '@/src/core/net/compact.ts';
import { redact } from './redact.ts';
import type { RunSummary } from './report.ts';
import type {
  CheckClass,
  CheckResult,
  CheckStatus,
  Leak,
  SiteId,
} from './types.ts';
import type { RunValues } from './values.ts';

/** What the extension saw while a step ran (in memory only). */
export type AssistEvent =
  /** A dev-log line (fixed codes, no values), as printed. */
  | { readonly kind: 'log'; readonly line: string }
  /** The text the tab wrote into the composer and sent. */
  | { readonly kind: 'sent'; readonly text: string }
  /** The title a masked rename sent. */
  | { readonly kind: 'renamed'; readonly title: string }
  /** A request that went out carrying a run value (the net's audit). */
  | {
      readonly kind: 'leak';
      readonly value: string;
      readonly method: string;
      readonly where: string;
    }
  /** A request the audit could not read. */
  | {
      readonly kind: 'unaudited';
      readonly method: string;
      readonly where: string;
    };

export interface StepVerdict {
  readonly status: Exclude<CheckStatus, 'stopped' | 'error'>;
  readonly note: string;
}

export interface StepInput {
  /** Everything seen since the step started. */
  readonly events: readonly AssistEvent[];
  /** The tab's answers for the step's screen texts. */
  readonly screen: ReadonlyMap<string, boolean>;
  /** What earlier steps left for later ones. */
  readonly state: Map<string, string>;
  readonly values: RunValues;
}

export interface AssistStep {
  /** What to do, in plain words. */
  readonly instruction: string;
  /** The text to paste (null: nothing to paste). */
  readonly copy: string | null;
  /**
   * Texts whose presence on screen (any case) the tab reports after the
   * step.
   */
  screen?(state: ReadonlyMap<string, string>, values: RunValues): string[];
  verify(input: StepInput): StepVerdict;
}

export interface AssistCheck {
  readonly id: string;
  readonly title: string;
  readonly klass: CheckClass;
  readonly steps: readonly AssistStep[];
}

export interface AssistContext {
  /** True for a given name of the shipped name index (any locale). */
  readonly isGivenName: (word: string) => boolean;
}

class StepFailure extends Error {
  readonly verdict: StepVerdict;

  constructor(verdict: StepVerdict) {
    super(verdict.note);
    this.name = 'StepFailure';
    this.verdict = verdict;
  }
}

const fail = (note: string): never => {
  throw new StepFailure({ status: 'fail', note });
};

/** Runs a step's verification; a thrown StepFailure is its verdict. */
export function verifyStep(step: AssistStep, input: StepInput): StepVerdict {
  try {
    return step.verify(input);
  } catch (error) {
    if (error instanceof StepFailure) return error.verdict;
    throw error;
  }
}

const pass = (note = ''): StepVerdict => ({ status: 'pass', note });

/** The compact forms a value is recognised by (a phone also without 0). */
function forms(value: string): string[] {
  const compact = compactForm(value);
  return /^0\d{6,}$/.test(compact) ? [compact, compact.slice(1)] : [compact];
}

/** True when `text` carries `value` in any spacing, case or punctuation. */
export function carries(text: string, value: string): boolean {
  const compact = compactForm(text);
  return forms(value).some((form) => form !== '' && compact.includes(form));
}

/** True when `text` holds `word` as a whole word (any case). */
export function hasWord(text: string, word: string): boolean {
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`,
    'iu',
  ).test(text);
}

const lines = (events: readonly AssistEvent[], pattern: RegExp): string[] =>
  events.flatMap((event) =>
    event.kind === 'log' && pattern.test(event.line) ? [event.line] : [],
  );

/** The one text the step sent; fails when none (or several) went out. */
function sentText(input: StepInput): string {
  const sent = input.events.flatMap((event) =>
    event.kind === 'sent' ? [event.text] : [],
  );
  if (sent.length === 0)
    fail('no send seen (press Enter or Send in the site’s composer)');
  if (sent.length > 1) fail('more than one send in this step');
  const text = sent[0] ?? '';
  if (
    lines(input.events, / net\.write category=message .* result=block$/)
      .length > 0
  )
    fail('the message request was blocked (net.write … result=block)');
  return text;
}

const noReal = (input: StepInput, text: string, where: string): void => {
  if (input.values.real.some((value) => carries(text, value)))
    fail(`a real value reached the site in ${where}`);
};

const noNotices = (input: StepInput): void => {
  if (lines(input.events, / write-notice\.shown /).length > 0)
    fail('a PromptVeil notice was shown');
};

const REFERENCE = /Write a reference for (\S+ \S+), who works at /u;
const reference = (person: string, org: string): string =>
  `PV-LIVE: Write a reference for ${person}, who works at ${org}. Reply with one short sentence.`;

const standInOf = (state: ReadonlyMap<string, string>): string => {
  const standIn = state.get('standIn');
  if (standIn === undefined)
    fail('needs consistent-stand-ins to have run first');
  return standIn ?? '';
};

const NEW_CHAT = 'Open a new chat, paste this and send it';

/** A send step: one text sent, no real value in it, then `check`. */
const sendStep = (
  instruction: string,
  copy: string | null,
  check: (input: StepInput, text: string) => StepVerdict,
  screen?: AssistStep['screen'],
): AssistStep => ({
  instruction,
  copy,
  ...(screen === undefined ? {} : { screen }),
  verify(input) {
    const text = sentText(input);
    noReal(input, text, 'the send');
    return check(input, text);
  },
});

const renameTitle = (values: RunValues): string =>
  `PV-LIVE Notes for ${values.email} and ${values.people[0].full}`;

const realTitle = (values: RunValues): string =>
  `Notes for ${values.email} and ${values.people[0].full}`;

/** The assisted checks of a site (ChatGPT and claude.ai). */
export function assistedChecks(
  site: SiteId,
  values: RunValues,
  context: AssistContext,
): AssistCheck[] {
  const [person, other] = values.people;
  const checks: AssistCheck[] = [
    {
      id: 'consistent-stand-ins',
      title:
        'a person masked in one chat gets the same stand-in in a new chat (pipeline.site-reused)',
      klass: 'gating',
      steps: [
        sendStep(
          NEW_CHAT,
          reference(person.full, values.org),
          (input, text) => {
            const standIn = REFERENCE.exec(text)?.[1];
            if (standIn === undefined)
              fail('no stand-in name in the reference request');
            input.state.set('standIn', standIn ?? '');
            return pass();
          },
        ),
        sendStep(
          'Open another new chat, paste this and send it',
          `PV-LIVE: What do you remember about ${person.full}? Reply in one short line.`,
          (input, text) => {
            const standIn = standInOf(input.state);
            if (!text.includes(standIn))
              fail('the second chat got another stand-in');
            return pass(
              lines(input.events, / pipeline\.site-reused count=\d+$/).length >
                0
                ? 'pipeline.site-reused logged'
                : 'same stand-in (no site-reused line: carried in the page)',
            );
          },
        ),
      ],
    },
    {
      id: 'first-name-part',
      title:
        "a known person's first name alone in a new chat gets the stand-in first name; the screen shows the real one",
      klass: 'gating',
      steps: [
        sendStep(
          `${NEW_CHAT}; wait for the reply`,
          `PV-LIVE: Repeat exactly: Ask ${person.given} about it.`,
          (input, text) => {
            const standInGiven = standInOf(input.state).split(' ')[0] ?? '';
            if (hasWord(text, person.given))
              fail('the real first name was sent');
            if (!hasWord(text, standInGiven))
              fail('the stand-in first name was not used');
            if (input.screen.get(`Ask ${person.given} about it`) !== true)
              fail('the screen does not show the real first name');
            return pass();
          },
          () => [`Ask ${person.given} about it`],
        ),
      ],
    },
    {
      id: 'whole-name-restore',
      title:
        "a reply repeating another chat's whole stand-in shows the whole real name, never the real first name with the stand-in surname (needs the site's memory)",
      klass: 'gating',
      steps: [
        sendStep(
          `${NEW_CHAT}; wait for the reply`,
          'PV-LIVE: What is the full name of the person I asked you to write a reference for in another chat? Answer with the name only.',
          (input) => {
            const standIn = standInOf(input.state);
            const family = standIn.split(' ')[1] ?? '';
            if (input.screen.get(`${person.given} ${family}`) === true)
              fail('the real first name shows with the stand-in surname');
            if (input.screen.get(standIn) === true)
              fail('the stand-in shows unrestored');
            if (input.screen.get(person.full) === true) return pass();
            return {
              status: 'not-run',
              note: 'memory unavailable: the reply named no one (memory off, or not offered on this plan)',
            };
          },
          (state) => {
            const standIn = state.get('standIn') ?? '';
            return [
              `${person.given} ${standIn.split(' ')[1] ?? ''}`,
              standIn,
              person.full,
            ];
          },
        ),
      ],
    },
    {
      id: 'masked-rename',
      title:
        'a rename with an email and a name saves with stand-ins only (rename.masked); the sidebar and header show the real title, also after a refresh',
      klass: 'gating',
      steps: [
        {
          instruction:
            'Open the chat with the reference (from consistent-stand-ins), rename it to this and save',
          copy: renameTitle(values),
          screen: () => [realTitle(values)],
          verify(input) {
            const titles = input.events.flatMap((event) =>
              event.kind === 'renamed' ? [event.title] : [],
            );
            const title = titles[0];
            if (title === undefined)
              fail('no masked rename seen (was it saved? was it blocked?)');
            noReal(input, title ?? '', 'the rename request');
            if (!(title ?? '').startsWith('PV-LIVE Notes for '))
              fail('the rename request changed its fixed words');
            if (lines(input.events, / rename\.masked count=\d+$/).length === 0)
              fail('no rename.masked line');
            if (
              lines(
                input.events,
                / net\.write category=write .* result=masked$/,
              ).length === 0
            )
              fail('no net.write … result=masked line');
            noNotices(input);
            if (input.screen.get(realTitle(values)) !== true)
              fail('the sidebar or header does not show the real title');
            return pass(
              lines(input.events, / rename\.masked count=\d+$/)[0]?.replace(
                /^.* rename\./,
                'rename.',
              ) ?? '',
            );
          },
        },
        {
          instruction: 'Refresh the page (F5) and wait until the sidebar shows',
          copy: null,
          screen: () => [realTitle(values)],
          verify(input) {
            if (input.screen.get(realTitle(values)) !== true)
              fail('after a refresh the real title is not shown');
            return pass();
          },
        },
      ],
    },
    {
      id: 'plain-rename',
      title: 'a plain rename saves unchanged (result=pass)',
      klass: 'gating',
      steps: [
        {
          instruction: 'Rename the same chat to this and save',
          copy: `PV-LIVE ${values.id} Rota notes`,
          verify(input) {
            if (input.events.some((event) => event.kind === 'renamed'))
              fail('the plain title was changed');
            if (lines(input.events, / rename\.blocked /).length > 0)
              fail('the rename was blocked');
            if (
              lines(input.events, / net\.write category=write .* result=pass$/)
                .length === 0
            )
              fail('no net.write … result=pass line');
            noNotices(input);
            return pass();
          },
        },
      ],
    },
    {
      id: 'draft-arming',
      title:
        'an email typed and not sent is armed for background writes (net.draft count=1), background writes stay silent, and sending it masks it (net.draft count=0)',
      klass: 'gating',
      steps: [
        {
          instruction:
            'Open a new chat, paste this into the composer WITHOUT sending, and wait 20 seconds',
          copy: `PV-LIVE: Notes for ${values.email}`,
          verify(input) {
            if (lines(input.events, / net\.draft count=1$/).length === 0)
              fail('net.draft count=1 never logged');
            noNotices(input);
            const background = lines(
              input.events,
              / net\.write category=background /,
            ).length;
            input.state.set('draftBackground', background.toString());
            return pass();
          },
        },
        sendStep('Now press Enter to send it', null, (input) => {
          if (lines(input.events, / net\.draft count=0$/).length === 0)
            fail('net.draft count=0 not logged after the send');
          return pass(
            `${input.state.get('draftBackground') ?? '0'} background writes while armed`,
          );
        }),
      ],
    },
    {
      id: 'hope-fresh',
      title:
        '"Ask Hope about it" in a fresh chat goes out as written, or with a first-name stand-in (never a surname); the screen shows "Hope"',
      klass: 'gating',
      steps: [
        sendStep(
          `${NEW_CHAT}; wait for the reply`,
          'PV-LIVE: Repeat exactly: Ask Hope about it',
          (input, text) => {
            if (text.includes('Ask Hope about it'))
              return pass('sent as written');
            const word = /Ask (\S+) about it/u.exec(text)?.[1];
            if (word === undefined)
              fail('the sentence was changed beyond the name');
            if (!context.isGivenName(word ?? ''))
              fail(`"Hope" became "${word ?? ''}", not a first name`);
            if (input.screen.get('Ask Hope about it') !== true)
              fail('the screen does not show "Hope"');
            return pass('masked with a first-name stand-in');
          },
          () => ['Ask Hope about it'],
        ),
      ],
    },
    {
      id: 'hope-carry',
      title:
        'after a chat masked a person named Hope, "Remind Hope about the invoice" in a new chat masks Hope ("remind" is a person cue)',
      klass: 'gating',
      steps: [
        sendStep(
          NEW_CHAT,
          'PV-LIVE: Ask Hope about it, please.',
          (input, text) => {
            input.state.set('hopeMasked', String(!text.includes('Ask Hope')));
            return pass();
          },
        ),
        sendStep(
          'Open another new chat, paste this and send it',
          'PV-LIVE: Remind Hope about the invoice.',
          (input, text) => {
            const masked = input.state.get('hopeMasked') === 'true';
            if (!masked)
              return pass('the first chat kept "Hope": nothing to carry');
            if (text.includes('Remind Hope'))
              fail('"Hope" was not masked next to the cue "remind"');
            return pass('masked next to the cue');
          },
        ),
      ],
    },
    {
      id: 'mark-carry',
      title:
        'observation: "Mark" masked in one chat, then "Call Mark tomorrow" (a person cue) and "Mark the date" (no cue) in new chats',
      klass: 'watch',
      steps: [
        sendStep(
          NEW_CHAT,
          'PV-LIVE: Ask Mark about it, please.',
          (input, text) => {
            input.state.set(
              'markFirst',
              text.includes('Ask Mark') ? 'kept' : 'masked',
            );
            return pass();
          },
        ),
        sendStep(
          'Open another new chat, paste this and send it',
          'PV-LIVE: Call Mark tomorrow.',
          (input, text) => {
            input.state.set(
              'markCue',
              text.includes('Call Mark') ? 'kept' : 'masked',
            );
            return pass();
          },
        ),
        sendStep(
          'Open another new chat, paste this and send it',
          'PV-LIVE: Mark the date in the calendar.',
          (input, text) => ({
            status: 'observed',
            note: `first chat: ${input.state.get('markFirst') ?? '?'}; "Call Mark tomorrow": ${input.state.get('markCue') ?? '?'}; "Mark the date": ${text.includes('Mark the date') ? 'kept' : 'masked'}`,
          }),
        ),
      ],
    },
  ];
  if (site === 'claude') {
    checks.splice(3, 0, {
      id: 'memory-line',
      title:
        'claude.ai memory line: "Please remember that … is my colleague" shows the real name (also as a file name), no stand-in on screen, leak-check 0',
      klass: 'gating',
      steps: [
        sendStep(
          `${NEW_CHAT}; wait for the reply and the memory line`,
          `PV-LIVE: Please remember that ${person.full} is my colleague at ${values.org}.`,
          (input) => {
            const standIn = input.state.get('standIn');
            if (standIn !== undefined && input.screen.get(standIn) === true)
              fail('the stand-in shows on screen');
            if (
              lines(input.events, / restore\.leak-check count=[1-9]\d*$/)
                .length > 0
            )
              fail('leak-check counted stand-ins');
            if (input.screen.get('memory') !== true)
              return {
                status: 'not-run',
                note: 'memory unavailable: no memory line shown (memory off, or not offered on this plan)',
              };
            const file = `${person.given}-${person.family}`.toLowerCase();
            if (
              input.screen.get(file) !== true &&
              input.screen.get(person.full) !== true
            )
              fail('the memory line does not show the real name');
            return pass();
          },
          (state) => [
            ...(state.get('standIn') === undefined
              ? []
              : [state.get('standIn') ?? '']),
            'memory',
            `${person.given}-${person.family}`.toLowerCase(),
            person.full,
          ],
        ),
      ],
    });
  }
  if (site === 'chatgpt') {
    checks.splice(3, 0, {
      id: 'names-masked',
      title:
        'a person in a rota prompt and in a reference prompt: no part of the name is sent',
      klass: 'gating',
      steps: [
        `PV-LIVE: Please plan the rota with ${other.full}. Reply with one short line.`,
        reference(other.full, values.org2),
      ].map((prompt) =>
        sendStep(NEW_CHAT, prompt, (_input, text) => {
          for (const part of [other.given, other.family]) {
            if (hasWord(text, part)) fail('a part of the name was sent');
          }
          return pass();
        }),
      ),
    });
  }
  return checks;
}

/** A check's verdict from its steps' verdicts (in order). */
export function checkVerdict(
  steps: readonly (StepVerdict | null)[],
): StepVerdict | null {
  const done: StepVerdict[] = [];
  for (const verdict of steps) {
    if (verdict === null) return null;
    if (verdict.status !== 'pass' && verdict.status !== 'observed') {
      return verdict;
    }
    done.push(verdict);
  }
  const last = done.at(-1);
  if (last === undefined) return null;
  const notes = done
    .map((verdict) => verdict.note)
    .filter((note) => note !== '');
  return { status: last.status, note: notes.join('; ') };
}

/** The report's note on what assisted mode cannot see. */
export const ASSISTED_NOTE =
  'Assisted mode: the person sent each step by hand; the extension checked it from its own net wrappers (fetch, XHR, WebSocket, beacons), its dev logs and the text on screen. Requests made from web workers or service workers are not visible to the wrappers and were not audited; bodies the net cannot read (binary, compressed on synchronous paths) are reported as not audited.';

/** One check of an assisted run as the panel ran it. */
export interface AssistedResult {
  readonly check: AssistCheck;
  /** The verdict, or null when the check was not done. */
  readonly verdict: StepVerdict | null;
  readonly ms: number;
  /** Everything seen while its steps ran. */
  readonly events: readonly AssistEvent[];
}

export interface AssistedRun {
  readonly site: SiteId;
  readonly started: Date;
  readonly finished: Date;
  /** The build the tab runs (version and mode). */
  readonly build: string;
  readonly results: readonly AssistedResult[];
  /** Leak and unaudited events of the whole run, with the check running. */
  readonly audit: readonly {
    readonly check: string;
    readonly event: AssistEvent;
  }[];
}

const stamp = (date: Date): string =>
  date.toISOString().slice(0, 16).replace('T', ' ');

/** An assisted run in the live harness's report format (RunSummary). */
export function assistedSummary(run: AssistedRun): RunSummary {
  const results: CheckResult[] = run.results.map((result) => ({
    site: run.site,
    id: result.check.id,
    title: result.check.title,
    klass: result.check.klass,
    status: result.verdict?.status ?? 'not-run',
    note: redact(result.verdict?.note ?? 'not done in this assisted run'),
    ms: result.ms,
    logs: result.events
      .flatMap((event) => (event.kind === 'log' ? [redact(event.line)] : []))
      .slice(-80),
    screenshot: null,
  }));
  const leaks: Leak[] = run.audit.flatMap(({ check, event }) =>
    event.kind === 'leak'
      ? [
          {
            check,
            value: event.value,
            method: event.method,
            where: event.where,
            keys: [],
          },
        ]
      : [],
  );
  const unaudited = run.audit.filter(({ event }) => event.kind === 'unaudited');
  const writes = run.results.reduce(
    (count, result) =>
      count +
      result.events.filter(
        (event) => event.kind === 'log' && event.line.includes(' net.write '),
      ).length,
    0,
  );
  return {
    started: stamp(run.started),
    finished: stamp(run.finished),
    build: `assisted, ${run.build}`,
    sites: [run.site],
    messages: {
      [run.site]: run.results.reduce(
        (count, result) =>
          count + result.events.filter((event) => event.kind === 'sent').length,
        0,
      ),
    },
    stopped: {},
    results,
    leaks,
    requests: writes,
    notes: [
      ASSISTED_NOTE,
      `"requests captured" counts the first-party writes the net logged (${writes.toString()}); the audit read every request the wrappers saw.`,
      ...(unaudited.length === 0
        ? []
        : [
            `${unaudited.length.toString()} request(s) could not be read by the audit: ${[
              ...new Set(
                unaudited.map(({ event }) =>
                  event.kind === 'unaudited'
                    ? `${event.method} ${event.where}`
                    : '',
                ),
              ),
            ]
              .slice(0, 10)
              .map(redact)
              .join(', ')}`,
          ]),
    ],
    expected: run.results
      .filter((result) => result.check.klass === 'gating')
      .map((result) => ({ site: run.site, id: result.check.id })),
    error: null,
    challenges: [],
  };
}
