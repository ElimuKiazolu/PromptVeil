import { describe, expect, it } from 'vitest';
import { auditRequests, bodyKeys, decodedForms } from '../../live/lib/audit.ts';
import { Budget, BudgetExceeded } from '../../live/lib/budget.ts';
import { promptOf, renameTitleOf } from '../../live/lib/payloads.ts';
import { redact } from '../../live/lib/redact.ts';
import {
  geminiVerdict,
  mergeVerdict,
  renderReport,
  type RunSummary,
} from '../../live/lib/report.ts';
import { stopReason } from '../../live/lib/stops.ts';
import type { CapturedRequest, CheckResult } from '../../live/lib/types.ts';
import {
  AUTH_HEADER,
  authBody,
  renameBody,
  sendBody,
} from '../../e2e/support/gemini-graphql.ts';

// Fictional values (reserved domain, made-up names).
const EMAIL = 'robin_hale@example.org';
const PERSON = 'Saoirse Pennington';

const request = (
  url: string,
  body: string,
  method = 'POST',
  check = 'c1',
): CapturedRequest => ({
  site: null,
  check,
  transport: 'http',
  method,
  url,
  body,
  at: 0,
});

describe('the live audit', () => {
  it('finds a value in any escaping, spacing or case, on any host', () => {
    const cases = [
      request(
        'https://chatgpt.com/backend-api/conversation',
        JSON.stringify({ text: `to ${EMAIL}` }),
      ),
      request(
        'https://geminiweb-pa.clients6.google.com/v1/executeGraphqlStream',
        sendBody(`Notes for ${EMAIL}`),
      ),
      request('https://play.google.com/log', `x=${encodeURIComponent(EMAIL)}`),
      request(
        'https://claude.ai/api/x',
        '{"t":"robin\\u005fhale\\u0040example.org"}',
      ),
      request('https://other.example/x?q=SAOIRSE%20PENNINGTON', ''),
    ];
    const leaks = auditRequests(cases, [EMAIL, PERSON]);
    expect(leaks.map((leak) => leak.where)).toEqual([
      'chatgpt.com/backend-api/conversation',
      'geminiweb-pa.clients6.google.com/v1/executeGraphqlStream',
      'play.google.com/log',
      'claude.ai/api/x',
      'other.example/x',
    ]);
    expect(leaks[0]).toMatchObject({
      check: 'c1',
      value: EMAIL,
      keys: ['text'],
    });
    expect(leaks[1]?.keys).toEqual(['count', 'ofs', 'req0___data__']);
  });

  it('passes stand-ins and ignores values too short to match safely', () => {
    const body = JSON.stringify({
      text: 'to kai.morrow42@example.net, ask Bo',
    });
    expect(
      auditRequests([request('https://claude.ai/x', body)], [EMAIL, 'Bo']),
    ).toEqual([]);
  });

  it('decodes percent and \\u escapes', () => {
    expect(decodedForms('a%40b+c')).toContain('a@b c');
    expect(decodedForms('a\\u0040b')).toContain('a@b');
    expect(decodedForms('%E0%A4%A')).toEqual(['%E0%A4%A']);
    expect(bodyKeys('not a body')).toEqual([]);
  });
});

describe('redaction before anything is written', () => {
  it('removes the Authorization field, cookies, Bearer tokens and token runs', () => {
    const text = `headers=${AUTH_HEADER} cookie: SID=abc; Bearer eyJhbGciOi.x.y token 0123456789abcdefABCDEF0123`;
    const out = redact(text);
    expect(out).not.toContain(AUTH_HEADER.slice(30, 60));
    expect(out).not.toContain('SID=abc');
    expect(out).not.toContain('eyJhbGciOi');
    expect(out).not.toContain('0123456789abcdefABCDEF0123');
    expect(redact(authBody())).not.toMatch(/SAPISIDHASH \d/);
    expect(redact('"botguardResponse":"AbC123"')).toBe(
      '"botguardResponse":"<redacted>"',
    );
  });

  it('keeps fictional addresses and dev-log codes; hides other addresses', () => {
    expect(redact(`to ${EMAIL} and me@gmail.com`)).toBe(
      `to ${EMAIL} and <email>`,
    );
    const line =
      '[PromptVeil] dev ab12 net.write category=message path=/v1/:id result=pass';
    expect(redact(line)).toBe(line);
  });
});

describe('stop pages', () => {
  it('stops on sign-in pages, challenges and usage limits', () => {
    expect(stopReason('https://accounts.google.com/v3/signin', '')).toBe(
      'sign-in',
    );
    expect(stopReason('https://claude.ai/login', '')).toBe('sign-in');
    expect(stopReason('https://chatgpt.com/', 'Verify you are human')).toBe(
      'challenge',
    );
    expect(
      stopReason(
        'https://gemini.google.com/app',
        'Our systems have detected unusual traffic from your computer',
      ),
    ).toBe('challenge');
    expect(
      stopReason(
        'https://claude.ai/new',
        'claude.ai Performing security verification This website uses a security service to protect against malicious bots. This page is displayed while the website verifies you are not a bot.',
      ),
    ).toBe('challenge');
    expect(
      stopReason('https://claude.ai/new', "You've reached your usage limit"),
    ).toBe('usage-limit');
    expect(
      stopReason('https://chatgpt.com/c/x', 'Write a reference for Priya'),
    ).toBeNull();
  });
});

describe('the message budget', () => {
  it('counts per site and stops at the limit', () => {
    const budget = new Budget(2);
    budget.take('claude');
    budget.take('claude');
    budget.take('gemini');
    expect(() => {
      budget.take('claude');
    }).toThrow(BudgetExceeded);
    expect(budget.count('claude')).toBe(2);
  });
});

describe('payloads', () => {
  it("reads each site's prompt and rename title", () => {
    const chatgpt = request(
      'https://chatgpt.com/backend-api/f/conversation',
      JSON.stringify({ messages: [{ content: { parts: ['hi there'] } }] }),
    );
    const claude = request(
      'https://claude.ai/api/organizations/o/chat_conversations/c/completion',
      JSON.stringify({ prompt: 'hello' }),
    );
    const gemini = request(
      'https://geminiweb-pa.clients6.google.com/v1/executeGraphqlStream',
      sendBody('bonjour'),
    );
    expect(promptOf('chatgpt', chatgpt)).toBe('hi there');
    expect(promptOf('claude', claude)).toBe('hello');
    expect(promptOf('gemini', gemini)).toBe('bonjour');
    expect(promptOf('gemini', request(gemini.url, authBody()))).toBeNull();
    expect(promptOf('claude', chatgpt)).toBeNull();
    expect(
      renameTitleOf(
        'chatgpt',
        request(
          'https://chatgpt.com/backend-api/conversation/id/abc/rename',
          '{"title":"T1"}',
        ),
      ),
    ).toBe('T1');
    expect(
      renameTitleOf(
        'claude',
        request(
          'https://claude.ai/api/organizations/o/chat_conversations/c',
          '{"name":"T2"}',
          'PUT',
        ),
      ),
    ).toBe('T2');
    expect(
      renameTitleOf(
        'gemini',
        request(
          'https://gemini.google.com/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery',
          renameBody('0123456789abcdef', 'T3'),
        ),
      ),
    ).toBe('T3');
    expect(
      renameTitleOf(
        'gemini',
        request('https://gemini.google.com/x/executeQuery?q=1', '', 'GET'),
      ),
    ).toBeNull();
  });
});

const result = (over: Partial<CheckResult>): CheckResult => ({
  site: 'claude',
  id: 'x',
  title: 'x',
  klass: 'gating',
  status: 'pass',
  note: '',
  ms: 10,
  logs: [],
  screenshot: null,
  ...over,
});

const run = (over: Partial<RunSummary>): RunSummary => ({
  started: '2026-12-27 10:00',
  finished: '2026-12-27 10:20',
  build: 'devlogs abc',
  sites: ['chatgpt', 'claude', 'gemini'],
  messages: { chatgpt: 3, claude: 4, gemini: 2 },
  stopped: {},
  results: [],
  leaks: [],
  requests: 10,
  notes: [],
  expected: [],
  error: null,
  challenges: [],
  ...over,
});

/** A passing check on each merge site (a verdict needs evidence). */
const both = (...extra: CheckResult[]): CheckResult[] => [
  result({ site: 'chatgpt' }),
  result({}),
  ...extra,
];

describe('the report', () => {
  it('allows a merge only when every ChatGPT and claude.ai Gating check passed', () => {
    expect(
      mergeVerdict(run({ results: [result({}), result({ site: 'chatgpt' })] }))
        .allowed,
    ).toBe(true);
    const failed = mergeVerdict(
      run({
        results: both(result({ status: 'fail', id: 'rename-masked' })),
      }),
    );
    expect(failed).toEqual({
      allowed: false,
      why: ['claude rename-masked: fail'],
    });
    // Watch items and Gemini never block a merge.
    expect(
      mergeVerdict(
        run({
          results: both(
            result({ klass: 'watch', status: 'fail' }),
            result({ site: 'gemini', status: 'fail' }),
          ),
        }),
      ).allowed,
    ).toBe(true);
    // Memory unavailable does not block; another not-run does.
    expect(
      mergeVerdict(
        run({
          results: both(
            result({ status: 'not-run', note: 'memory unavailable: plan' }),
          ),
        }),
      ).allowed,
    ).toBe(true);
    expect(
      mergeVerdict(
        run({
          results: both(result({ status: 'not-run', note: 'budget used up' })),
        }),
      ).allowed,
    ).toBe(false);
    expect(
      mergeVerdict(run({ results: both(), stopped: { claude: 'challenge' } }))
        .allowed,
    ).toBe(false);
    expect(mergeVerdict(run({ sites: ['gemini'] })).allowed).toBe(false);
    expect(
      mergeVerdict(
        run({
          results: both(),
          leaks: [
            {
              check: 'c',
              value: EMAIL,
              method: 'POST',
              where: 'claude.ai/x',
              keys: [],
            },
          ],
        }),
      ).allowed,
    ).toBe(false);
  });

  it('never allows a merge without evidence', () => {
    // A run that captured traffic but ran no check (setup failed).
    expect(mergeVerdict(run({})).why).toEqual([
      'chatgpt: no checks ran',
      'claude: no checks ran',
    ]);
    expect(
      mergeVerdict(run({ results: both(), error: 'worker did not answer' })),
    ).toEqual({
      allowed: false,
      why: ['run ended early: worker did not answer'],
    });
    // A Gating check of the full list without a result (a filtered run).
    expect(
      mergeVerdict(
        run({
          results: both(),
          expected: [
            { site: 'claude', id: 'x' },
            { site: 'claude', id: 'masked-rename' },
          ],
        }),
      ),
    ).toEqual({ allowed: false, why: ['claude masked-rename: no result'] });
    expect(renderReport(run({ error: 'worker did not answer' }))).toContain(
      'Run ended early: worker did not answer',
    );
  });

  it('says per site whether a security check came up and was solved', () => {
    const text = renderReport(
      run({
        results: both(),
        challenges: [
          { site: 'claude', solved: true, seconds: 34 },
          { site: 'gemini', solved: false, seconds: 120 },
        ],
      }),
    );
    expect(text).toContain(
      'Security checks: chatgpt none; claude solved by hand after 34 s; gemini not solved within 120 s',
    );
    // A solved check does not block a merge.
    expect(
      mergeVerdict(
        run({
          results: both(),
          challenges: [{ site: 'claude', solved: true, seconds: 34 }],
        }),
      ).allowed,
    ).toBe(true);
  });

  it('decides shipping Gemini from its own Gating checks', () => {
    expect(
      geminiVerdict(run({ results: [result({ site: 'gemini' })] })).allowed,
    ).toBe(true);
    expect(
      geminiVerdict(
        run({ results: [result({ site: 'gemini', status: 'error' })] }),
      ).allowed,
    ).toBe(false);
  });

  it('renders the verdicts, a row per check and redacted logs', () => {
    const text = renderReport(
      run({
        results: [
          result({ site: 'chatgpt' }),
          result({
            id: 'send',
            status: 'fail',
            note: 'a | b',
            logs: [`net.write ${AUTH_HEADER}`],
            screenshot: 'claude-send.png',
          }),
        ],
        notes: ['Mark carried: masked'],
      }),
    );
    expect(text).toContain(
      '**Merge to main: not allowed** (claude send: fail)',
    );
    expect(text).toContain(
      '| claude | send | Gating | fail | 10 | a \\| b ([screenshot](claude-send.png)) |',
    );
    expect(text).toContain('- Mark carried: masked');
    expect(text).not.toContain(AUTH_HEADER.slice(30, 60));
  });
});
