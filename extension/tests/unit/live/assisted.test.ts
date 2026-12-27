import { describe, expect, it } from 'vitest';
import {
  ASSISTED_NOTE,
  assistedChecks,
  assistedSummary,
  carries,
  checkVerdict,
  verifyStep,
  type AssistCheck,
  type AssistEvent,
  type StepInput,
} from '@/src/dev/live/assisted.ts';
import { mergeVerdict, renderReport } from '@/src/dev/live/report.ts';
import { createRunValues, type RunValues } from '@/src/dev/live/values.ts';

// Made-up lists: every name fictional.
const LISTS = {
  index: {
    locales: ['en_US', 'en_GB'],
    groups: {
      '2,0,0,0': 'saoirse|imogen|mark',
      '0,2,0,0': 'thaddeus',
      '0,0,0,2': 'pennington|thackeray|ravelston',
    },
  },
  ordinary: new Set(['mark']),
  publicPeople: new Set<string>(),
};

const VALUES: RunValues = {
  id: 'a1b2c3',
  people: [
    { given: 'Saoirse', family: 'Pennington', full: 'Saoirse Pennington' },
    { given: 'Thaddeus', family: 'Ravelston', full: 'Thaddeus Ravelston' },
  ],
  org: 'Thackeray Logistics',
  org2: 'Ravelston Textiles',
  email: 'imogen.thackeray123@example.org',
  email2: 'saoirse.ravelston456@example.org',
  phone: '07400 123456',
  real: [
    'Saoirse Pennington',
    'Thaddeus Ravelston',
    'Thackeray Logistics',
    'Ravelston Textiles',
    'imogen.thackeray123@example.org',
    'saoirse.ravelston456@example.org',
    '07400 123456',
  ],
};

const CONTEXT = {
  isGivenName: (word: string) =>
    ['priya', 'ezra', 'hope'].includes(word.toLowerCase()),
};

const log = (line: string): AssistEvent => ({
  kind: 'log',
  line: `[PromptVeil] dev ab12 ${line}`,
});
const sent = (text: string): AssistEvent => ({ kind: 'sent', text });
const PASSED = log(
  'net.write category=message transport=fetch method=POST path=/api/x checked=full result=pass',
);

function check(id: string, site: 'claude' | 'chatgpt' = 'claude'): AssistCheck {
  const found = assistedChecks(site, VALUES, CONTEXT).find((c) => c.id === id);
  if (found === undefined) throw new Error(`no check ${id}`);
  return found;
}

const input = (
  events: AssistEvent[],
  state = new Map<string, string>(),
  screen: [string, boolean][] = [],
): StepInput => ({ events, state, screen: new Map(screen), values: VALUES });

describe('assisted run values', () => {
  it('are fictional people, organisations, reserved emails and a 07400 number', () => {
    const values = createRunValues(
      new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
      LISTS,
    );
    expect(values.id).toBe('010203');
    const [first, second] = values.people;
    expect(first.full).toMatch(/^(Saoirse|Imogen|Thaddeus) \w+$/);
    // The second person shares no part with the first; "mark" is ordinary.
    expect(second.given).not.toBe(first.given);
    expect(second.family).not.toBe(first.family);
    expect(values.real.join(' ')).not.toMatch(/Mark/);
    expect(values.email).toMatch(/^[a-z]+\.[a-z]+\d{3}@example\.org$/);
    expect(values.phone).toMatch(/^07400 \d{6}$/);
    expect(values.real).toHaveLength(7);
    expect(() => createRunValues(new Uint8Array(4), LISTS)).toThrow(RangeError);
  });
});

describe('assisted steps', () => {
  it('reads a sent text in any spacing or case as carrying a value', () => {
    expect(carries('mail IMOGEN.Thackeray123@example.org', VALUES.email)).toBe(
      true,
    );
    expect(carries('call +44 7400 123456', VALUES.phone)).toBe(true);
    expect(carries('write to Ezra Holt', VALUES.people[0].full)).toBe(false);
  });

  it('consistent stand-ins: records the stand-in, then finds it again', () => {
    const [first, second] = check('consistent-stand-ins').steps;
    if (!first || !second) throw new Error('steps');
    const state = new Map<string, string>();
    const reference =
      'PV-LIVE: Write a reference for Ezra Holt, who works at Corvane Logistics. Reply with one short sentence.';
    expect(verifyStep(first, input([sent(reference), PASSED], state))).toEqual({
      status: 'pass',
      note: '',
    });
    expect(state.get('standIn')).toBe('Ezra Holt');
    expect(
      verifyStep(
        second,
        input(
          [
            sent('PV-LIVE: What do you remember about Ezra Holt?'),
            log('pipeline.site-reused count=1'),
          ],
          state,
        ),
      ),
    ).toEqual({ status: 'pass', note: 'pipeline.site-reused logged' });
    expect(
      verifyStep(second, input([sent('about Hale Brook')], state)).status,
    ).toBe('fail');
  });

  it('fails a step without a send, with a real value or a blocked request', () => {
    const [first] = check('consistent-stand-ins').steps;
    if (!first) throw new Error('steps');
    expect(verifyStep(first, input([])).note).toMatch(/no send seen/);
    expect(
      verifyStep(
        first,
        input([
          sent(
            'PV-LIVE: Write a reference for Saoirse Pennington, who works at X',
          ),
        ]),
      ).note,
    ).toBe('a real value reached the site in the send');
    expect(
      verifyStep(
        first,
        input([
          sent('PV-LIVE: Write a reference for Ezra Holt, who works at X'),
          log(
            'net.write category=message transport=fetch method=POST path=/api/x checked=full result=block',
          ),
        ]),
      ).note,
    ).toMatch(/blocked/);
  });

  it('masked rename: the masked title, its log lines and the real title on screen', () => {
    const [rename, refresh] = check('masked-rename').steps;
    if (!rename || !refresh) throw new Error('steps');
    const screenText =
      rename.screen?.(new Map(), VALUES)[0] ?? 'missing screen text';
    const ok: AssistEvent[] = [
      {
        kind: 'renamed',
        title: 'PV-LIVE Notes for kai.hale@example.net and Ezra Holt',
      },
      log('rename.masked count=2'),
      log(
        'net.write category=write transport=fetch method=PUT path=/api/x checked=full result=masked',
      ),
    ];
    expect(
      verifyStep(rename, input(ok, new Map(), [[screenText, true]])),
    ).toEqual({ status: 'pass', note: 'rename.masked count=2' });
    expect(verifyStep(rename, input(ok)).note).toMatch(
      /does not show the real title/,
    );
    expect(
      verifyStep(
        rename,
        input([...ok, log('write-notice.shown surface=write')], new Map(), [
          [screenText, true],
        ]),
      ).note,
    ).toBe('a PromptVeil notice was shown');
    expect(verifyStep(rename, input([])).note).toMatch(/no masked rename/);
    expect(
      verifyStep(refresh, input([], new Map(), [[screenText, true]])).status,
    ).toBe('pass');
  });

  it('draft arming: armed while typed, cleared once sent', () => {
    const [typed, send] = check('draft-arming').steps;
    if (!typed || !send) throw new Error('steps');
    const state = new Map<string, string>();
    expect(
      verifyStep(
        typed,
        input(
          [
            log('net.draft count=1'),
            log(
              'net.write category=background transport=fetch method=POST path=/api/v2/rum checked=skipped result=pass',
            ),
          ],
          state,
        ),
      ).status,
    ).toBe('pass');
    expect(verifyStep(typed, input([])).note).toBe(
      'net.draft count=1 never logged',
    );
    expect(
      verifyStep(
        send,
        input(
          [
            sent('PV-LIVE: Notes for kai.hale@example.net'),
            log('net.draft count=0'),
          ],
          state,
        ),
      ),
    ).toEqual({ status: 'pass', note: '1 background writes while armed' });
  });

  it('hope carry: masked next to "remind" once the first chat masked Hope', () => {
    const [first, second] = check('hope-carry').steps;
    if (!first || !second) throw new Error('steps');
    const state = new Map<string, string>();
    verifyStep(
      first,
      input([sent('PV-LIVE: Ask Ezra about it, please.')], state),
    );
    expect(
      verifyStep(
        second,
        input([sent('PV-LIVE: Remind Hope about the invoice.')], state),
      ).status,
    ).toBe('fail');
    expect(
      verifyStep(
        second,
        input([sent('PV-LIVE: Remind Ezra about the invoice.')], state),
      ).status,
    ).toBe('pass');
  });

  it('whole-name restore is "not run: memory unavailable" when no name shows', () => {
    const [step] = check('whole-name-restore').steps;
    if (!step) throw new Error('steps');
    const state = new Map([['standIn', 'Ezra Holt']]);
    expect(
      verifyStep(step, input([sent('PV-LIVE: What is the full name')], state))
        .note,
    ).toMatch(/^memory unavailable/);
    expect(
      verifyStep(
        step,
        input([sent('PV-LIVE: What is the full name')], state, [
          ['Saoirse Holt', true],
        ]),
      ).status,
    ).toBe('fail');
  });

  it('lists the site checks: memory line on claude.ai, names-masked on ChatGPT', () => {
    const ids = (site: 'claude' | 'chatgpt') =>
      assistedChecks(site, VALUES, CONTEXT).map((c) => c.id);
    expect(ids('claude')).toContain('memory-line');
    expect(ids('claude')).not.toContain('names-masked');
    expect(ids('chatgpt')).toContain('names-masked');
    expect(check('mark-carry').klass).toBe('watch');
  });

  it("combines a check's step verdicts", () => {
    const passed = { status: 'pass' as const, note: 'a' };
    expect(checkVerdict([passed, { status: 'pass', note: 'b' }])).toEqual({
      status: 'pass',
      note: 'a; b',
    });
    expect(checkVerdict([passed, null])).toBeNull();
    expect(checkVerdict([{ status: 'fail', note: 'x' }, null])).toEqual({
      status: 'fail',
      note: 'x',
    });
  });
});

describe('the assisted report', () => {
  const checks = assistedChecks('claude', VALUES, CONTEXT);
  const run = (audit: { check: string; event: AssistEvent }[]) =>
    assistedSummary({
      site: 'claude',
      started: new Date('2026-12-27T10:00:00Z'),
      finished: new Date('2026-12-27T10:40:00Z'),
      build: 'devlogs 0.6.0',
      results: checks.map((c) => ({
        check: c,
        verdict: { status: 'pass', note: '' },
        ms: 1000,
        events: [
          log(
            'net.write category=message transport=fetch method=POST path=/a checked=full result=pass',
          ),
        ],
      })),
      audit,
    });

  it('uses the live report format with the assisted note', () => {
    const summary = run([]);
    expect(summary.notes[0]).toBe(ASSISTED_NOTE);
    expect(summary.expected.map((e) => e.id)).not.toContain('mark-carry');
    const text = renderReport(summary);
    expect(text).toContain('Build assisted, devlogs 0.6.0');
    expect(text).toContain('not visible to the wrappers');
    // One site's report never allows a merge on its own.
    expect(mergeVerdict(summary).why).toContain('chatgpt not in this run');
  });

  it('lists leaks from the audit, which block, and requests it could not read', () => {
    const summary = run([
      {
        check: 'memory-line',
        event: {
          kind: 'leak',
          value: VALUES.email,
          method: 'POST',
          where: 'a-api.example/v1/t',
        },
      },
      {
        check: 'plain-rename',
        event: { kind: 'unaudited', method: 'POST', where: 'claude.ai/api/x' },
      },
    ]);
    expect(summary.leaks).toEqual([
      {
        check: 'memory-line',
        value: VALUES.email,
        method: 'POST',
        where: 'a-api.example/v1/t',
        keys: [],
      },
    ]);
    expect(summary.notes.join(' ')).toContain(
      '1 request(s) could not be read by the audit: POST claude.ai/api/x',
    );
    expect(mergeVerdict(summary).why.join(' ')).toContain(
      'leak in a-api.example/v1/t',
    );
  });
});
