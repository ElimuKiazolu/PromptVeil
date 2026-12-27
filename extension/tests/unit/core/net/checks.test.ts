import { describe, expect, it } from 'vitest';
import { SECRET_TOKENS } from '../detect/rules/secret-tokens.ts';
import { chatgptNetRules } from '@/src/adapters/chatgpt.ts';
import { requestTexts } from '@/src/net/request.ts';
import {
  collectJsonStrings,
  compactForms,
  decideRequest,
  parseJsonText,
  violatesTier1,
  violatesTier2,
  type NetKnowledge,
} from '@/src/core/net/checks.ts';
import { normaliseReal } from '@/src/core/detect/normal-form.ts';
import { compactForm } from '@/src/core/net/compact.ts';
import { netForms } from '@/src/core/net/forms.ts';
import { createFormHasher } from '@/src/core/net/hash.ts';
import { createRollingHash, rollingBase } from '@/src/core/net/rolling.ts';
import { isSpikeStandIn } from '@/src/core/spike-standin.ts';
import type { CountryCode } from '@/src/shared/country.ts';
import { MAX_BLOCKED_FORMS } from '@/src/shared/net-protocol.ts';
import type { EntitySubtype, EntityType } from '@/src/shared/entities.ts';

const KEY = 'c3'.repeat(32);
/** An AWS-format key ID built at run time (no scanner-matching literal). */
const AWS_KEY = SECRET_TOKENS.AWS_ACCESS_KEY ?? '';
const matcher = {
  rolling: createRollingHash(rollingBase(KEY)),
  hash: createFormHasher(KEY),
};

interface Masked {
  type: EntityType;
  subtype?: EntitySubtype | null;
  country?: CountryCode | null;
  value: string;
}

/** The net's knowledge after the given values were masked in this tab. */
function knowledge(
  real: (string | Masked)[] = [],
  standIns: string[] = [],
): NetKnowledge {
  const rollingByLength = new Map<number, Set<number>>();
  const formHashes = new Set<string>();
  for (const entry of real) {
    const masked: Masked =
      typeof entry === 'string' ? { type: 'EMAIL', value: entry } : entry;
    const normalised = normaliseReal(
      masked.type,
      masked.subtype ?? null,
      masked.country ?? null,
      masked.value,
    );
    for (const form of netForms(masked.type, masked.value, normalised)) {
      const values = rollingByLength.get(form.length) ?? new Set<number>();
      values.add(matcher.rolling.of(form));
      rollingByLength.set(form.length, values);
      formHashes.add(matcher.hash(form));
    }
  }
  return {
    standIns: new Set(standIns),
    isStandIn: isSpikeStandIn,
    rollingByLength,
    formHashes,
    messageExempt: new Set<string>(),
    exempt: new Set<string>(),
    draft: { rollingByLength: new Map(), formHashes: new Set<string>() },
    matcher,
  };
}

describe('collectJsonStrings and parseJsonText', () => {
  it('collects every string value and key, however deep', () => {
    const value = {
      a: 'one',
      list: ['two', { b: 'three', n: 4, t: true, z: null }],
    };
    expect(collectJsonStrings(value).sort()).toEqual(
      ['a', 'b', 'list', 'n', 'one', 't', 'three', 'two', 'z'].sort(),
    );
  });

  it('decodes JSON escapes when parsing', () => {
    const json = parseJsonText('{"x":"dana\\u0040example.com"}');
    expect(collectJsonStrings(json)).toContain('dana@example.com');
  });

  it('returns undefined for text that is not JSON', () => {
    expect(parseJsonText('plain text')).toBeUndefined();
    expect(parseJsonText('{not json')).toBeUndefined();
    expect(parseJsonText('  [1,2]')).toEqual([1, 2]);
  });

  it('stops at an unreasonable nesting depth', () => {
    let deep: unknown = 'bottom';
    for (let i = 0; i < 200; i += 1) deep = [deep];
    expect(collectJsonStrings(deep)).toEqual([]);
  });
});

describe('tier 1: message text', () => {
  it('blocks an email that is not a stand-in', () => {
    expect(violatesTier1(['write to dana@example.com'], knowledge())).toBe(
      true,
    );
  });

  it('allows stand-ins issued in this tab, in any case', () => {
    const k = knowledge([], ['ops-standin@example.org']);
    expect(violatesTier1(['to OPS-STANDIN@example.org'], k)).toBe(false);
  });

  it('allows stand-ins in the spike format from an earlier page load', () => {
    expect(
      violatesTier1(
        ['old standin.4@example.net and standin.2.ab12@example.net'],
        knowledge(),
      ),
    ).toBe(false);
  });

  it('allows text without emails', () => {
    expect(violatesTier1(['hello', ''], knowledge())).toBe(false);
  });
});

describe('tier 2: known real values anywhere', () => {
  it('blocks a request carrying a value masked in this tab', () => {
    expect(
      violatesTier2(
        ['{"q":"DANA@example.com"}'],
        knowledge(['dana@example.com']),
      ),
    ).toBe(true);
  });

  it('allows other emails, such as the account email in settings calls', () => {
    expect(
      violatesTier2(
        ['account: me@example.org'],
        knowledge(['dana@example.com']),
      ),
    ).toBe(false);
  });

  it('does nothing before any value is masked or without a key', () => {
    expect(violatesTier2(['dana@example.com'], knowledge())).toBe(false);
    expect(
      violatesTier2(['dana@example.com'], {
        ...knowledge(['dana@example.com']),
        matcher: null,
      }),
    ).toBe(false);
  });

  // Published example values (libphonenumber, HMRC tutorial NINO,
  // python-stdnum CPF, Braintree test card, SWIFT registry IBAN) and a
  // made-up AWS-shaped key.
  const VALUES: (Masked & { writings: string[] })[] = [
    {
      type: 'PHONE',
      country: 'GB',
      value: '07400 123456',
      writings: [
        'call 07400 123456',
        'call +44 7400 123456',
        'call 0044-7400-123-456',
        'call (07400)123456',
        '{"tel":"+447400123456"}',
      ],
    },
    {
      type: 'NATIONAL_ID',
      subtype: 'UK_NINO',
      country: 'GB',
      value: 'AB 12 34 56 C',
      writings: ['ni AB123456C', 'ni ab 12 34 56 c', 'ni AB-12-34-56-C'],
    },
    {
      type: 'NATIONAL_ID',
      subtype: 'BR_CPF',
      country: 'BR',
      value: '390.533.447-05',
      writings: ['cpf 39053344705', 'cpf 390 533 447 05'],
    },
    {
      type: 'CARD',
      value: '4111 1111 1111 1111',
      writings: ['card=4111111111111111', 'card 4111-1111-1111-1111'],
    },
    {
      type: 'BANK',
      subtype: 'IBAN',
      value: 'GB82 WEST 1234 5698 7654 32',
      writings: ['iban gb82west12345698765432', 'GB82-WEST-1234-5698-7654-32'],
    },
    {
      type: 'SECRET',
      value: AWS_KEY,
      writings: [
        `key=${AWS_KEY.toLowerCase()}`,
        (AWS_KEY.match(/.{4}/gu) ?? []).join(' '),
      ],
    },
  ];

  it.each(VALUES)(
    'blocks $type $value in any common writing',
    ({ writings, ...masked }) => {
      const k = knowledge([masked]);
      for (const writing of writings) {
        expect(violatesTier2([writing], k), writing).toBe(true);
      }
      // Other values of the same shape pass.
      expect(violatesTier2(['nothing masked here: 1234 5678'], k)).toBe(false);
    },
  );

  it('blocks values written with full-width characters', () => {
    expect(
      violatesTier2(['ＡＢ１２３４５６Ｃ'], knowledge([VALUES[1] ?? 'x'])),
    ).toBe(true);
  });

  it('ignores values shorter than six letters and digits', () => {
    const k = knowledge([{ type: 'SECRET', value: 'pw-12' }]);
    expect(k.formHashes.size).toBe(0);
    expect(violatesTier2(['password pw-12'], k)).toBe(false);
  });

  it('needs the keyed hash to agree, not only the rolling value', () => {
    const k = knowledge(['dana@example.com']);
    // The same rolling values, but hashes of other forms.
    const forged: NetKnowledge = {
      ...k,
      formHashes: new Set([matcher.hash('somethingelse')]),
    };
    expect(violatesTier2(['dana@example.com'], forged)).toBe(false);
  });
});

describe('decideRequest', () => {
  it('checks the custom terms on requests the full check does not read (F6)', () => {
    const k = knowledge();
    const term = knowledge([{ type: 'CUSTOM', value: 'Project Falcon' }]);
    const withTerms: NetKnowledge = {
      ...k,
      terms: {
        rollingByLength: term.rollingByLength,
        formHashes: term.formHashes,
      },
    };
    const texts = { all: ['status of project-falcon'], user: null };
    expect(decideRequest(texts, withTerms)).toEqual({
      block: true,
      tier: 2,
      forms: [...term.formHashes],
    });
    expect(
      decideRequest(texts, withTerms, true, false, undefined, false),
    ).toEqual({ block: false });
    expect(decideRequest(texts, k)).toEqual({ block: false });
  });

  it('checks the draft values on background writes only (P8.4)', () => {
    const k = knowledge();
    const drafted = knowledge(['dana@example.com']);
    const withDraft: NetKnowledge = {
      ...k,
      draft: {
        rollingByLength: drafted.rollingByLength,
        formHashes: drafted.formHashes,
      },
    };
    const texts = { all: ['note: DANA@example.com'], user: null };
    expect(decideRequest(texts, withDraft)).toEqual({ block: false });
    expect(decideRequest(texts, withDraft, true)).toEqual({ block: false });
    expect(decideRequest(texts, withDraft, false, true)).toEqual({
      block: true,
      tier: 2,
      forms: [...drafted.formHashes],
    });
    expect(decideRequest(texts, k, false, true)).toEqual({ block: false });
  });

  it('applies tier 1 only to the user text of first-party writes', () => {
    const k = knowledge();
    expect(decideRequest({ all: ['dana@example.com'], user: null }, k)).toEqual(
      { block: false },
    );
    expect(
      decideRequest(
        { all: ['dana@example.com'], user: ['dana@example.com'] },
        k,
      ),
    ).toEqual({
      block: true,
      tier: 1,
      emails: 1,
      forms: [matcher.hash('danaexamplecom')],
    });
  });

  it('counts the distinct emails of a tier-1 block', () => {
    expect(
      decideRequest(
        {
          all: [],
          user: [
            'dana@example.com and DANA@example.com',
            'ops@example.org, standin.1@example.net',
          ],
        },
        knowledge([], ['standin.1@example.net']),
      ),
    ).toEqual({
      block: true,
      tier: 1,
      emails: 2,
      // Keyed hashes of the compact forms, one per distinct email.
      forms: [matcher.hash('danaexamplecom'), matcher.hash('opsexampleorg')],
    });
  });

  it('applies tier 2 to every request and lists the forms found', () => {
    const k = knowledge(['dana@example.com']);
    expect(
      decideRequest(
        { all: ['https://x.example/?e=dana@example.com'], user: null },
        k,
      ),
    ).toEqual({ block: true, tier: 2, forms: [...k.formHashes] });
  });

  it('lists each form of a tier-2 block once, every masked value found', () => {
    const k = knowledge([
      'dana@example.com',
      { type: 'PHONE', value: '07400 123456' },
    ]);
    const verdict = decideRequest(
      {
        all: ['dana@example.com twice: DANA@EXAMPLE.COM', 'call 07400-123-456'],
        user: null,
      },
      k,
    );
    expect(
      verdict.block && verdict.tier === 2 && [...verdict.forms].sort(),
    ).toEqual([...k.formHashes].sort());
  });

  it('caps the forms a tier-2 block lists', () => {
    const emails = Array.from(
      { length: MAX_BLOCKED_FORMS + 5 },
      (_, i) => `person${i.toString()}@example.com`,
    );
    const verdict = decideRequest(
      { all: [emails.join(' ')], user: null },
      knowledge(emails),
    );
    expect(verdict.block && verdict.tier === 2 && verdict.forms.length).toBe(
      MAX_BLOCKED_FORMS,
    );
  });

  it('allows a masked message', () => {
    expect(
      decideRequest(
        {
          all: ['write to standin.1@example.net'],
          user: ['write to standin.1@example.net'],
        },
        knowledge(['dana@example.com'], ['standin.1@example.net']),
      ),
    ).toEqual({ block: false });
  });
});

describe('names decided per chat (P7.4)', () => {
  const name = { type: 'PERSON' as const, value: 'Barack Obama' };
  const exempt = (): NetKnowledge => {
    const k = knowledge([name]);
    return { ...k, messageExempt: new Set(k.formHashes) };
  };
  const texts = {
    all: ['Summarise what Barack Obama said.'],
    user: ['Summarise what Barack Obama said.'],
  };

  it('leaves an exempt public name to the message check on message requests', () => {
    expect(decideRequest(texts, exempt(), true)).toEqual({ block: false });
  });

  it('still blocks it on every other request', () => {
    const verdict = decideRequest(texts, exempt(), false);
    expect(verdict.block && verdict.tier).toBe(2);
  });

  it('blocks other masked values on message requests as before', () => {
    const k = exempt();
    const both = knowledge([name, 'dana@example.com']);
    const verdict = decideRequest(
      {
        all: ['Barack Obama and dana@example.com'],
        user: null,
      },
      { ...both, messageExempt: k.messageExempt },
      true,
    );
    expect(verdict.block && verdict.tier).toBe(2);
  });
});

describe("the user's own decisions (P9)", () => {
  const email = 'dana@example.com';
  const hashOf = (value: string): string => matcher.hash(compactForm(value));
  const texts = { all: [`Write to ${email}.`], user: [`Write to ${email}.`] };

  it('lets a never-mask value through tier 1 and tier 2 on every request', () => {
    const k = knowledge([email]);
    expect(decideRequest(texts, k, true).block).toBe(true);
    const allowed: NetKnowledge = {
      ...k,
      exempt: new Set([hashOf(email), ...k.formHashes]),
    };
    expect(decideRequest(texts, allowed, true)).toEqual({ block: false });
    expect(decideRequest(texts, allowed, false)).toEqual({ block: false });
  });

  it('lets a released value through only where it is released', () => {
    const k = knowledge([email]);
    const released = new Set([hashOf(email), ...k.formHashes]);
    expect(decideRequest(texts, k, true, false, released)).toEqual({
      block: false,
    });
    // Without the release, the same request is blocked (tier 1 first).
    const verdict = decideRequest(texts, k, true);
    expect(verdict.block && verdict.tier).toBe(1);
  });

  it('still blocks other values next to an allowed one', () => {
    const other = 'kai@example.org';
    const k = knowledge([email, other]);
    const verdict = decideRequest(
      { all: [`${email} and ${other}`], user: [`${email} and ${other}`] },
      { ...k, exempt: new Set([hashOf(email)]) },
      true,
    );
    expect(verdict.block).toBe(true);
  });
});

describe('the email policy on tier 1 (FB-1)', () => {
  const texts = (value: string) => ({ all: [value], user: [value] });
  const hashOf = (value: string): string => matcher.hash(compactForm(value));

  it('stops no email when emails are off', () => {
    const k: NetKnowledge = {
      ...knowledge(),
      emailPolicy: { mode: 'off', only: new Set() },
    };
    expect(decideRequest(texts('mail dana@example.com'), k, true)).toEqual({
      block: false,
    });
  });

  it('stops only the listed emails in "only"', () => {
    const k: NetKnowledge = {
      ...knowledge(),
      emailPolicy: {
        mode: 'only',
        only: new Set([hashOf('dana@example.com')]),
      },
    };
    expect(decideRequest(texts('mail kai@example.org'), k, true)).toEqual({
      block: false,
    });
    const verdict = decideRequest(texts('mail dana@example.com'), k, true);
    expect(verdict.block && verdict.tier).toBe(1);
  });
});

describe('compactForms', () => {
  it('adds the unescaped form only when it differs', () => {
    expect(compactForms('07400 123456')).toEqual(['07400123456']);
    expect(compactForms('a &amp; b')).toEqual(['aampb', 'ab']);
    expect(compactForms('a & b')).toEqual(['ab']);
  });
});

describe('tier 2 on decoded request text', () => {
  const k = knowledge([
    {
      type: 'NATIONAL_ID',
      subtype: 'UK_NINO',
      country: 'GB',
      value: 'AB123456C',
    },
    { type: 'PHONE', country: 'GB', value: '07400 123456' },
  ]);
  const request = (url: string, ...texts: string[]) =>
    requestTexts(
      {
        url: new URL(url),
        method: 'POST',
        body: { texts, skipped: null, encoding: null, form: false },
      },
      chatgptNetRules,
    );

  it('finds a value %-encoded in the query or path', () => {
    const query = request(
      'https://telemetry.example/x?d=%41%42%31%32%33%34%35%36%43',
    );
    expect(violatesTier2(query.all, k)).toBe(true);
    const path = request('https://telemetry.example/u/%2B44%207400%20123456');
    expect(violatesTier2(path.all, k)).toBe(true);
  });

  it('finds a value written with JSON escapes in a string', () => {
    const json = request(
      'https://telemetry.example/log',
      '{"v":"\\u0041\\u0042123456\\u0043"}',
    );
    expect(violatesTier2(json.all, k)).toBe(true);
  });

  it('passes request text without the values', () => {
    const clean = request(
      'https://telemetry.example/x?d=%41%42',
      '{"v":"standin"}',
    );
    expect(violatesTier2(clean.all, k)).toBe(false);
  });
});

describe('tier 2 on text the site escaped', () => {
  // Published example values (libphonenumber, HMRC tutorial NINO, SWIFT
  // registry IBAN, Braintree test card) and a fictional address.
  const SPACED: Masked[] = [
    { type: 'PHONE', country: 'GB', value: '07400 123456' },
    {
      type: 'NATIONAL_ID',
      subtype: 'UK_NINO',
      country: 'GB',
      value: 'AB 12 34 56 C',
    },
    { type: 'BANK', subtype: 'IBAN', value: 'GB82 WEST 1234 5698 7654 32' },
    { type: 'CARD', value: '4111 1111 1111 1111' },
    { type: 'ADDRESS', value: '221B Baker Street, London NW1 6XE' },
  ];
  const SPACES = ['&#x20;', '&#32;', '&nbsp;', '&#xA0;', '\u00a0', '\u202f'];

  /** How ChatGPT saves markdown: spaces as entities, punctuation escaped. */
  const escapeLike = (value: string, space: string): string =>
    value.replace(/ /gu, space).replace(/[.,\-_@]/gu, (c) => `\\${c}`);

  it.each(SPACED)('blocks $type $value written with entities', (masked) => {
    const k = knowledge([masked]);
    for (const space of SPACES) {
      const content = `Note: ${escapeLike(masked.value, space)} thanks`;
      const body = JSON.stringify({ writing_block: { content } });
      expect(violatesTier2([body, content], k), space).toBe(true);
    }
  });

  it('blocks a masked email in markdown-escaped form', () => {
    const k = knowledge(['robin_hale@example.com']);
    expect(
      violatesTier2([String.raw`Write to robin\_hale\@example\.com`], k),
    ).toBe(true);
  });

  it('passes escaped text without the values', () => {
    const k = knowledge(SPACED);
    expect(
      violatesTier2(['Dear&#x20;team,&nbsp;the\\-plan&#x20;is&#x20;below'], k),
    ).toBe(false);
  });
});

describe('background writes (P6.5 live evidence)', () => {
  const describeWriteOf = (path: string, body: string) =>
    requestTexts(
      {
        url: new URL(path, 'https://chatgpt.com'),
        method: 'POST',
        body: { texts: [body], skipped: null, encoding: null, form: false },
      },
      chatgptNetRules,
    ).write;

  it('classifies Statsig, telemetry intake and sentinel as background', () => {
    for (const path of [
      '/ces/v1/rgstr?k=client-key&gz=1',
      '/ces/v1/telemetry/intake',
      '/ces/statsc/flush',
      '/v1/telemetry/intake',
      '/backend-api/sentinel/chat-requirements/finalize',
      '/backend-api/sentinel/chat-requirements',
    ]) {
      expect(describeWriteOf(path, '{"a":"b c"}')?.surface).toBe('background');
    }
  });

  it('still reads the user text of telemetry intake and sentinel writes', () => {
    const write = describeWriteOf(
      '/backend-api/sentinel/chat-requirements',
      JSON.stringify({ note: 'mail dana@example.com' }),
    );
    expect(write?.user).toContain('mail dana@example.com');
    expect(
      decideRequest({ all: [], user: write?.user ?? [] }, knowledge()).block,
    ).toBe(true);
  });

  it('checks /ces/ telemetry with tier 2 only (owner, P8.4)', () => {
    for (const path of [
      '/ces/v1/rgstr',
      '/ces/v1/telemetry/intake',
      '/ces/statsc/flush',
    ]) {
      const write = describeWriteOf(
        path,
        JSON.stringify({
          events: [{ metadata: { text: 'mail dana@example.com' } }],
        }),
      );
      expect(write?.surface).toBe('background');
      expect(write?.skipped).toBe(true);
    }
  });

  it('keeps other first-party writes as unknown writes', () => {
    for (const path of [
      '/backend-api/conversation/abc',
      '/cesx/v1/rgstr',
      '/backend-api/sentinelx',
    ]) {
      expect(describeWriteOf(path, '{"title":"x"}')?.surface).toBe('write');
    }
  });
});
