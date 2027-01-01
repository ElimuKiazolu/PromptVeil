/**
 * Multi-turn restoration and leak test (P13): scripted chats of 5 to 9
 * turns with the extension in headless Chrome, against the local copies of
 * ChatGPT, claude.ai and Gemini (never the real sites).
 *
 * Each chat belongs to one fictional person (tests/fixtures/identities.json,
 * plus a published test card number, a generated IBAN and an invented date
 * of birth; fixture phone numbers in fictional ranges, which the detector
 * leaves as written by design, are replaced by a generated issued-range
 * mobile number). The first turn gives the name, email and phone number; later
 * turns, in a seeded order, add the card, IBAN, national ID and date of
 * birth, repeat earlier values, or ask for edits without any. The copy's
 * "AI" replies through a reply handler that reads the stand-ins out of the
 * prompt it received (the turn's template with its slots) and writes them
 * back in 2 to 4 sentences, in the forms a real reply uses: as sent, a
 * possessive, the first or last name alone, a phone number with other
 * spacing, a card's last four digits, an IBAN or ID without spaces, a date
 * of birth in ISO form. Replies also mention values from earlier turns.
 *
 * Measured (paper's targets: restoration >= 98%, stand-ins left visible
 * <= 1% of mentions, 0 real values in requests):
 * - restoration: each mention shows the real value in the same form
 *   (sentence by sentence), after the reply arrives and again after the
 *   chat is reloaded; a mention still showing the stand-in is a stand-in
 *   left visible;
 * - the user's own messages shown with their real values;
 * - consistency: a value repeated in a later turn gets the same stand-in;
 * - leaks: every request the copies received (messages, titles, any other)
 *   searched for every real value (decoded, unescaped, in any spacing,
 *   case or punctuation, as the harness audit does); values the detector
 *   missed are counted apart (sent as written).
 *
 * Writes <out>/results.json and results.md (counts, rates with 95% Wilson
 * intervals; no values).
 *
 *   node tests/e2e/eval-multiturn.ts [--no-build] [--chats 10]
 *     [--sites chatgpt,claude,gemini] [--seed 1303] [--out <dir>]
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildForE2e, e2eExtensionDir } from './build.ts';
import { carries } from './checks/common.ts';
import {
  CHATGPT,
  CLAUDE,
  GEMINI,
  launch,
  sleep,
  type SiteProfile,
  type Tab,
} from './support/browser.ts';
import { startSite, type Reply } from './support/site.ts';
import { generated } from './support/values.ts';

const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));

function valueOf(flag: string, fallback: string): string {
  const i = process.argv.indexOf(flag);
  return i === -1 ? fallback : (process.argv[i + 1] ?? fallback);
}

const SITES: Readonly<Record<string, SiteProfile>> = {
  chatgpt: CHATGPT,
  claude: CLAUDE,
  gemini: GEMINI,
};
const siteNames = valueOf('--sites', 'chatgpt,claude,gemini').split(',');
for (const name of siteNames) {
  if (!(name in SITES)) throw new Error(`unknown site ${name}`);
}
const chatsPerSite = Number(valueOf('--chats', '10'));
const seed = Number(valueOf('--seed', '1303'));
const outDir = valueOf('--out', at('../../../eval/results/multiturn'));
if (!Number.isInteger(chatsPerSite) || chatsPerSite < 1) {
  throw new Error('--chats needs a positive integer');
}
if (!Number.isInteger(seed)) throw new Error('--seed needs an integer');

/** ms to wait for a reply's restoration, and for a reloaded chat's. */
const RESTORE_WAIT_MS = 15_000;

// ----------------------------------------------------------- randomness

function hashed(label: string): Buffer {
  return createHash('sha256').update(`${seed.toString()} ${label}`).digest();
}

/** A seeded number in [0, 1) for a label. */
function unit(label: string): number {
  return hashed(label).readUInt32BE(0) / 2 ** 32;
}

function pickOf<T>(items: readonly T[], label: string): T {
  const item = items[Math.floor(unit(label) * items.length)];
  if (item === undefined) throw new Error('empty list');
  return item;
}

function shuffledOf<T>(items: readonly T[], label: string): T[] {
  return items
    .map((item, i) => ({ item, key: unit(`${label} ${i.toString()}`) }))
    .sort((a, b) => a.key - b.key)
    .map(({ item }) => item);
}

// -------------------------------------------------------------- persons

type Slot = 'name' | 'email' | 'phone' | 'id' | 'card' | 'iban' | 'dob';
const SLOTS: readonly Slot[] = [
  'name',
  'email',
  'phone',
  'id',
  'card',
  'iban',
  'dob',
];

/**
 * The two published test card numbers the detector keeps detectable as
 * real-looking cards (Braintree's Visa, Adyen's Amex; see
 * reserved-values.ts): the other published test numbers are stand-in
 * ranges and are left as written by design.
 */
const TEST_CARDS = ['4111 1111 1111 1111', '3700 000000 00002'];

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

interface Identity {
  country: string;
  name: { value: string };
  email: { value: string };
  phone: { value: string };
  validExample: { value: string };
}

type Person = Readonly<Record<Slot, string>>;

/** Fixture countries whose phone numbers are in fictional ranges. */
const FICTIONAL_RANGE_PHONES = new Set(['US', 'GB', 'FR', 'CA']);

function persons(): Person[] {
  const fixtures = JSON.parse(
    readFileSync(at('../fixtures/identities.json'), 'utf8'),
  ) as Identity[];
  return fixtures.map((identity, i) => {
    const label = `person ${i.toString()}`;
    const day = 1 + Math.floor(unit(`${label} day`) * 28);
    const month = pickOf(MONTHS, `${label} month`);
    const year = 1958 + Math.floor(unit(`${label} year`) * 44);
    return {
      name: identity.name.value,
      email: identity.email.value,
      // Numbers in never-issued fictional ranges are left as written by
      // design; these persons get an issued-range mobile number instead.
      phone: FICTIONAL_RANGE_PHONES.has(identity.country)
        ? generated.ukMobile(`multiturn ${label}`)
        : identity.phone.value,
      id: identity.validExample.value,
      card: pickOf(TEST_CARDS, `${label} card`),
      iban: generated.iban(`multiturn ${label}`),
      dob: `${day.toString()} ${month} ${year.toString()}`,
    };
  });
}

// ---------------------------------------------------------------- turns

const FIRST_TURN =
  "Hi, I'm {name}. Please help me write to my bank. My email is {email} and my phone is {phone}.";

const LATER_TURNS: readonly string[] = [
  'My card {card} was charged twice last week. Add that to the letter.',
  'Also mention my account {iban} for the refund.',
  'They asked for my ID number, which is {id}. Should I include it?',
  'My date of birth is {dob}, in case they need it for security.',
  'Make the letter shorter and friendlier, please.',
  'Change the sign-off so it ends with my name, {name}.',
  'Use {email} as the reply address and drop the phone number.',
  'Can you add a line asking them to call {phone} after 5 pm?',
  'Summarise everything you have about me in a short list.',
  'Thanks. Now write a short text message I can send if they do not reply.',
];

function slotsOf(template: string): Slot[] {
  return [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1] as Slot);
}

function fill(template: string, values: Readonly<Record<string, string>>) {
  return template.replace(/\{(\w+)\}/g, (_m, slot: string) => {
    const value = values[slot];
    if (value === undefined) throw new Error(`no value for ${slot}`);
    return value;
  });
}

/** The template as a pattern: literal text, each slot captured. */
function patternOf(template: string): RegExp {
  const parts = template.split(/\{\w+\}/);
  const escaped = parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${escaped.join('(.+?)')}$`, 's');
}

// --------------------------------------------------------- reply forms

type Form =
  | 'as-sent'
  | 'possessive'
  | 'first-name'
  | 'last-name'
  | 'compact'
  | 'dashed'
  | 'last-four'
  | 'iso-date';

const FORMS: Readonly<Record<Slot, readonly Form[]>> = {
  name: ['as-sent', 'possessive', 'first-name', 'last-name'],
  email: ['as-sent'],
  phone: ['as-sent', 'compact', 'dashed'],
  id: ['as-sent', 'compact'],
  card: ['as-sent', 'last-four'],
  iban: ['as-sent', 'compact'],
  dob: ['as-sent', 'iso-date'],
};

/** Sentence per slot and form; {v} is the value in that form. */
function sentence(slot: Slot, form: Form, draft: string): string {
  const lead = `In draft ${draft},`;
  switch (slot) {
    case 'name':
      if (form === 'possessive') return `${lead} it refers to {v} account.`;
      if (form === 'first-name') return `${lead} the greeting says Hello {v}.`;
      if (form === 'last-name') {
        return `${lead} the bank knows the {v} family as customers.`;
      }
      return `${lead} the letter is signed {v}.`;
    case 'email':
      return `${lead} replies go to {v} only.`;
    case 'phone':
      return `${lead} the callback number is {v} today.`;
    case 'id':
      return `${lead} the ID number given is {v} as asked.`;
    case 'card':
      return form === 'last-four'
        ? `${lead} the disputed card ends in {v} as stated.`
        : `${lead} the disputed card is {v} as stated.`;
    case 'iban':
      return `${lead} the refund goes to {v} by transfer.`;
    case 'dob':
      return `${lead} the date of birth reads {v} for security.`;
  }
}

const monthIndex = (name: string): number => MONTHS.indexOf(name) + 1;

/** A value in a form; null when this value cannot be written that way. */
function inForm(slot: Slot, form: Form, value: string): string | null {
  const words = value.split(' ');
  switch (form) {
    case 'as-sent':
      return value;
    case 'possessive':
      return `${value}'s`;
    case 'first-name':
      return words.length === 2 ? (words[0] ?? null) : null;
    case 'last-name':
      return words.length === 2 ? (words[1] ?? null) : null;
    case 'compact':
      return value.replace(/[\s.-]/g, '');
    case 'dashed':
      return value.trim().replace(/\s+/g, '-');
    case 'last-four': {
      const digits = value.replace(/\D/g, '');
      return digits.length >= 12 ? digits.slice(-4) : null;
    }
    case 'iso-date': {
      const m = /^(\d{1,2}) ([A-Z][a-z]+) (\d{4})$/.exec(value);
      if (m === null || slot !== 'dob') return null;
      const month = monthIndex(m[2] ?? '');
      if (month === 0) return null;
      return `${m[3] ?? ''}-${month.toString().padStart(2, '0')}-${(m[1] ?? '').padStart(2, '0')}`;
    }
  }
}

// ------------------------------------------------------------- scoring

interface Mention {
  readonly slot: Slot;
  readonly form: Form;
  /** The sentence as the page should show it (real value). */
  readonly real: string;
  /** The sentence as the AI wrote it (stand-in). */
  readonly standIn: string;
}

type Outcome = 'restored' | 'stand-in' | 'other';

interface Tally {
  mentions: number;
  restored: number;
  standInVisible: number;
  other: number;
}

const newTally = (): Tally => ({
  mentions: 0,
  restored: 0,
  standInVisible: 0,
  other: 0,
});

function add(tally: Tally, outcome: Outcome): void {
  tally.mentions += 1;
  if (outcome === 'restored') tally.restored += 1;
  else if (outcome === 'stand-in') tally.standInVisible += 1;
  else tally.other += 1;
}

function outcomeOf(page: string, mention: Mention): Outcome {
  if (page.includes(mention.real)) return 'restored';
  if (page.includes(mention.standIn)) return 'stand-in';
  return 'other';
}

/** Waits until the page shows every real sentence (or the time is up). */
async function settle(tab: Tab, mentions: readonly Mention[]): Promise<string> {
  const until = Date.now() + RESTORE_WAIT_MS;
  for (;;) {
    const page = await tab.text();
    if (mentions.every((m) => page.includes(m.real)) || Date.now() > until) {
      return page;
    }
    await sleep(200);
  }
}

/** 95% Wilson interval of k out of n, as percentages. */
function wilson(
  k: number,
  n: number,
): { rate: number; low: number; high: number } {
  if (n === 0) return { rate: NaN, low: NaN, high: NaN };
  const z = 1.959964;
  const p = k / n;
  const denominator = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denominator;
  const half =
    (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denominator;
  return {
    rate: 100 * p,
    low: 100 * Math.max(0, centre - half),
    high: 100 * Math.min(1, centre + half),
  };
}

// ----------------------------------------------------------------- run

interface SiteResult {
  chats: number;
  turns: number;
  unalignedTurns: number;
  afterReply: Tally;
  afterReload: Tally;
  bySlotForm: Record<string, Tally>;
  userMessages: { shown: number; total: number };
  consistency: { same: number; repeats: number };
  notMasked: Record<string, number>;
}

if (!process.argv.includes('--no-build')) {
  console.log('building .output/chrome-mv3-e2e …');
  await buildForE2e();
}

const people = persons();
const site = await startSite();
const harness = await launch(site, e2eExtensionDir());
const realValues = people.flatMap((person) =>
  SLOTS.map((slot) => person[slot]),
);
const results: Record<string, SiteResult> = {};

/** What the reply handler needs about the turn being sent. */
let current: {
  template: string;
  standIns: Map<Slot, string>;
  person: Person;
  draft: (k: number) => string;
  mentions: Mention[];
  label: string;
  unaligned: boolean;
  masked: Map<Slot, boolean>;
  consistency: { same: number; repeats: number };
} | null = null;

site.replyWith((prompt): Reply | null => {
  const turn = current;
  if (turn === null) return null;
  const match = patternOf(turn.template).exec(prompt);
  const slots = slotsOf(turn.template);
  if (match === null) {
    turn.unaligned = true;
  } else {
    slots.forEach((slot, i) => {
      const sent = match[i + 1] ?? '';
      const real = turn.person[slot];
      const masked = !carries(sent, real);
      turn.masked.set(slot, masked);
      if (!masked) return;
      const earlier = turn.standIns.get(slot);
      if (earlier !== undefined) {
        turn.consistency.repeats += 1;
        if (earlier === sent) turn.consistency.same += 1;
      }
      turn.standIns.set(slot, sent);
    });
  }
  // 2 to 4 mentions of values known so far in this chat.
  const known = [...turn.standIns.keys()];
  const count = Math.min(
    known.length,
    2 + Math.floor(unit(`${turn.label} n`) * 3),
  );
  const chosen = shuffledOf(known, `${turn.label} slots`).slice(0, count);
  const sentences: string[] = [];
  chosen.forEach((slot, k) => {
    const standIn = turn.standIns.get(slot);
    if (standIn === undefined) return;
    const forms = FORMS[slot].filter(
      (form) =>
        inForm(slot, form, standIn) !== null &&
        inForm(slot, form, turn.person[slot]) !== null,
    );
    const form = pickOf(forms, `${turn.label} form ${slot}`);
    const shape = sentence(slot, form, turn.draft(k));
    const mention: Mention = {
      slot,
      form,
      real: shape.replace('{v}', inForm(slot, form, turn.person[slot]) ?? ''),
      standIn: shape.replace('{v}', inForm(slot, form, standIn) ?? ''),
    };
    turn.mentions.push(mention);
    sentences.push(mention.standIn);
  });
  if (sentences.length === 0) sentences.push('Understood, here is the update.');
  return { text: sentences.join(' ') };
});

try {
  for (const siteName of siteNames) {
    const profile = SITES[siteName];
    if (profile === undefined) continue;
    const result: SiteResult = {
      chats: 0,
      turns: 0,
      unalignedTurns: 0,
      afterReply: newTally(),
      afterReload: newTally(),
      bySlotForm: {},
      userMessages: { shown: 0, total: 0 },
      consistency: { same: 0, repeats: 0 },
      notMasked: {},
    };
    results[siteName] = result;
    const tab = await harness.openTab(undefined, profile);
    for (let c = 0; c < chatsPerSite; c += 1) {
      const person = people[c % people.length];
      if (person === undefined) continue;
      const chatLabel = `${siteName} chat ${c.toString()}`;
      const later = shuffledOf(LATER_TURNS, `${chatLabel} order`).slice(
        0,
        4 + Math.floor(unit(`${chatLabel} length`) * 5),
      );
      const standIns = new Map<Slot, string>();
      const chatMentions: Mention[] = [];
      const consistency = result.consistency;
      for (const [t, template] of [FIRST_TURN, ...later].entries()) {
        const turnLabel = `${chatLabel} turn ${t.toString()}`;
        const mentions: Mention[] = [];
        const masked = new Map<Slot, boolean>();
        current = {
          template,
          standIns,
          person,
          draft: (k) =>
            `${(c + 1).toString()}.${(t + 1).toString()}.${(k + 1).toString()}`,
          mentions,
          label: turnLabel,
          unaligned: false,
          masked,
          consistency,
        };
        const prompt = fill(template, person);
        await tab.send(prompt, { newChat: t === 0 });
        result.turns += 1;
        if (current.unaligned) result.unalignedTurns += 1;
        for (const [slot, wasMasked] of masked) {
          if (!wasMasked)
            result.notMasked[slot] = (result.notMasked[slot] ?? 0) + 1;
        }
        const page = await settle(tab, mentions);
        for (const mention of mentions) {
          const outcome = outcomeOf(page, mention);
          add(result.afterReply, outcome);
          const key = `${mention.slot} ${mention.form}`;
          result.bySlotForm[key] ??= newTally();
          add(result.bySlotForm[key], outcome);
        }
        result.userMessages.total += 1;
        if (page.includes(prompt)) result.userMessages.shown += 1;
        chatMentions.push(...mentions);
      }
      current = null;
      await tab.reload();
      const reloaded = await settle(tab, chatMentions);
      for (const mention of chatMentions) {
        add(result.afterReload, outcomeOf(reloaded, mention));
      }
      result.chats += 1;
      console.log(
        `${siteName} chat ${(c + 1).toString()}/${chatsPerSite.toString()}: ${result.afterReply.restored.toString()}/${result.afterReply.mentions.toString()} restored so far`,
      );
    }
    await tab.close();
  }
} finally {
  site.replyWith(null);
  await harness.close();
  await site.close();
}

// ----------------------------------------------------------------- leaks

const decoded = (url: string): string => {
  try {
    return decodeURIComponent(url);
  } catch (error) {
    if (error instanceof URIError) return url;
    throw error;
  }
};
let leakHits = 0;
let messageHits = 0;
const leakHosts: Record<string, number> = {};
const profiles = Object.values(SITES);
for (const request of site.requests) {
  const text = `${request.url} ${decoded(request.url)} ${request.body}`;
  const isMessage = profiles.some((p) => p.isMessageRequest(request));
  for (const value of realValues) {
    if (carries(text, value)) {
      leakHits += 1;
      if (isMessage) messageHits += 1;
      leakHosts[request.host] = (leakHosts[request.host] ?? 0) + 1;
    }
  }
}
const notMaskedTotal = Object.values(results).reduce(
  (sum, r) => sum + Object.values(r.notMasked).reduce((a, b) => a + b, 0),
  0,
);

// ---------------------------------------------------------------- report

const sum = (pick: (r: SiteResult) => Tally): Tally => {
  const total = newTally();
  for (const r of Object.values(results)) {
    const t = pick(r);
    total.mentions += t.mentions;
    total.restored += t.restored;
    total.standInVisible += t.standInVisible;
    total.other += t.other;
  }
  return total;
};
const overall = {
  afterReply: sum((r) => r.afterReply),
  afterReload: sum((r) => r.afterReload),
};
const pct = (w: { rate: number; low: number; high: number }): string =>
  Number.isNaN(w.rate)
    ? 'n/a'
    : `${w.rate.toFixed(1)} (${w.low.toFixed(1)}–${w.high.toFixed(1)})`;

const requestsSeen = site.requests.length;
const report = {
  seed,
  chatsPerSite,
  sites: results,
  overall,
  leaks: {
    requests: requestsSeen,
    realValueHits: leakHits,
    inMessageText: messageHits,
    byHost: leakHosts,
    sentAsWrittenSlots: notMaskedTotal,
  },
};
mkdirSync(outDir, { recursive: true });
writeFileSync(`${outDir}/results.json`, JSON.stringify(report, null, 2) + '\n');

const lines = [
  '# Multi-turn restoration and leak test',
  '',
  `Seed ${seed.toString()}, ${chatsPerSite.toString()} chats per site, 5 to 9 turns each, local copies of the sites. Rates in %, 95% Wilson intervals.`,
  '',
  '| Site | Chats | Turns | Mentions | Restored (reply) | Stand-in visible (reply) | Restored (after reload) | User messages shown real | Same stand-in on repeat |',
  '|---|---|---|---|---|---|---|---|---|',
];
const row = (
  name: string,
  r: { afterReply: Tally; afterReload: Tally },
  extra: string[],
): string =>
  `| ${name} | ${extra[0] ?? ''} | ${extra[1] ?? ''} | ${r.afterReply.mentions.toString()} | ${pct(wilson(r.afterReply.restored, r.afterReply.mentions))} | ${pct(wilson(r.afterReply.standInVisible, r.afterReply.mentions))} | ${pct(wilson(r.afterReload.restored, r.afterReload.mentions))} | ${extra[2] ?? ''} | ${extra[3] ?? ''} |`;
let userShown = 0;
let userTotal = 0;
let same = 0;
let repeats = 0;
let chats = 0;
let turns = 0;
for (const [name, r] of Object.entries(results)) {
  userShown += r.userMessages.shown;
  userTotal += r.userMessages.total;
  same += r.consistency.same;
  repeats += r.consistency.repeats;
  chats += r.chats;
  turns += r.turns;
  lines.push(
    row(name, r, [
      r.chats.toString(),
      r.turns.toString(),
      `${r.userMessages.shown.toString()}/${r.userMessages.total.toString()}`,
      `${r.consistency.same.toString()}/${r.consistency.repeats.toString()}`,
    ]),
  );
}
lines.push(
  row('All', overall, [
    chats.toString(),
    turns.toString(),
    `${userShown.toString()}/${userTotal.toString()}`,
    `${same.toString()}/${repeats.toString()}`,
  ]),
);
lines.push(
  '',
  '**Restoration by value and form (after the reply, all sites)**',
  '',
  '| Value | Form | Mentions | Restored | Stand-in visible |',
  '|---|---|---|---|---|',
);
const bySlotForm: Record<string, Tally> = {};
for (const r of Object.values(results)) {
  for (const [key, t] of Object.entries(r.bySlotForm)) {
    bySlotForm[key] ??= newTally();
    const into = bySlotForm[key];
    into.mentions += t.mentions;
    into.restored += t.restored;
    into.standInVisible += t.standInVisible;
    into.other += t.other;
  }
}
for (const [key, t] of Object.entries(bySlotForm).sort()) {
  const [slot, form] = key.split(' ');
  lines.push(
    `| ${slot ?? ''} | ${form ?? ''} | ${t.mentions.toString()} | ${t.restored.toString()} | ${t.standInVisible.toString()} |`,
  );
}
lines.push(
  '',
  '**Leak test**',
  '',
  `- Requests received by the copies: ${requestsSeen.toString()}.`,
  `- Real values found in them (every request, every value, decoded and in any spacing, case or punctuation): ${leakHits.toString()}, of which in message text: ${messageHits.toString()}.`,
  `- Values the detector left as written (not masked, so not a restoration case): ${notMaskedTotal.toString()}.`,
  `- Turns whose received prompt did not match its template: ${Object.values(
    results,
  )
    .reduce((s, r) => s + r.unalignedTurns, 0)
    .toString()}.`,
);
writeFileSync(`${outDir}/results.md`, lines.join('\n') + '\n');
console.log(lines.join('\n'));
