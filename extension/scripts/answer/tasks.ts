/**
 * The answer-quality task set (P13): 210 everyday requests that carry
 * personal details, seven kinds of task (email, letter, summary, schedule,
 * record, rewrite, advice), three templates each, ten tasks per template.
 *
 * Every value is fictional: invented names, organisations and street
 * names; email addresses on example.com (RFC 2606); UK mobile numbers in
 * the 07400 range and fixture phone numbers outside fictional ranges;
 * Braintree's and Adyen's published test card numbers (the two the
 * detector keeps detectable); generated IBANs, NINOs, SSNs and CPFs with
 * valid check digits and made-up bank codes. Everything is seeded, so the
 * same tasks come out every time (their SHA-256 is checked by the later
 * steps).
 *
 * Each task is written in three forms: as the user wrote it (the unmasked
 * and PromptVeil conditions start from it), with typed placeholders
 * ([PERSON_1], [EMAIL_1], …; the "tags" baseline) and with the values
 * deleted (the "deletion" baseline). The baselines mask exactly the
 * values the template inserted, so they get perfect detection; PromptVeil
 * masks what its own detector finds.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generated } from '../../tests/e2e/support/values.ts';

export const TASK_SEED = 1302;

export type Slot =
  | 'name'
  | 'first'
  | 'name2'
  | 'first2'
  | 'org'
  | 'email'
  | 'phone'
  | 'address'
  | 'dob'
  | 'card'
  | 'iban'
  | 'id';

/** The placeholder type of each slot (tags baseline). */
const TAG_OF: Readonly<Record<Slot, string>> = {
  name: 'PERSON',
  first: 'PERSON',
  name2: 'PERSON',
  first2: 'PERSON',
  org: 'ORGANISATION',
  email: 'EMAIL',
  phone: 'PHONE',
  address: 'ADDRESS',
  dob: 'DATE_OF_BIRTH',
  card: 'CARD_NUMBER',
  iban: 'IBAN',
  id: 'ID_NUMBER',
};

/** A first name stands for the same person as the full name. */
const SAME_AS: Partial<Record<Slot, Slot>> = { first: 'name', first2: 'name2' };

export type TaskKind =
  'email' | 'letter' | 'summary' | 'schedule' | 'record' | 'rewrite' | 'advice';

const TEMPLATES: Readonly<Record<TaskKind, readonly string[]>> = {
  email: [
    'Write a short email to my landlord, {name2}, saying the boiler at {address} has been broken since Monday. Sign it from me, {name}, and ask them to call me on {phone}.',
    'Draft a polite email to {name2} at {org} asking to move our meeting to next Thursday. My name is {name} and my email is {email}.',
    "Help me write an email to the HR team at {org} to update my details: new phone {phone}, new address {address}. I'm {name}, date of birth {dob}.",
  ],
  letter: [
    'Write a formal letter to my bank disputing a charge on my card {card}. My name is {name}, my address is {address}, and any refund should go to {iban}.',
    "I need a letter asking {org} to set up a direct debit from my account {iban}. I'm {name}; you can reach me at {email} or {phone}.",
    'Draft a complaint to my card issuer: my card {card} was used for a purchase I did not make. Include my name, {name}, and my date of birth, {dob}, for identification.',
  ],
  summary: [
    'Summarise these meeting notes in three bullet points: {name2} from {org} called on Tuesday. {first2} wants the contract signed by Friday and will send it to {email}. {name} needs to confirm the price first and can be reached on {phone}.',
    'Turn this into a short summary for my manager: I met {name2} from {org} today. {first2} agreed to a pilot starting next month. The follow-up owner is {name}, email {email}.',
    "Summarise this voicemail: Hi, this is {name2} from {org}. I'm calling for {name} about the parcel for {address}. Please call me back on {phone}.",
  ],
  schedule: [
    'Plan a one-hour meeting next week between {name} ({email}) and {name2} from {org}. Suggest an agenda and write the invitation text.',
    "I'm {name} and I'm moving to {address} next month. Make a to-do list for the move, including telling {org} and my bank, with rough dates.",
    'Write a reminder message for {name2} about a dentist appointment on Friday at 10 am. They can rearrange it by calling {phone}.',
  ],
  record: [
    'Turn this into a JSON object with the fields name, dateOfBirth, idNumber, phone and email: {name}, born {dob}, ID number {id}, phone {phone}, email {email}.',
    'Fill in a simple two-column table (field, value) from this: customer {name}, address {address}, email {email}, account {iban}.',
    'Create a contact card for {name2}, who works at {org}. Phone {phone}, email {email}, office address {address}.',
  ],
  rewrite: [
    "Rewrite this to sound more professional: hey {first2}, it's {name} here, need the invoice for {org} asap, send it to {email} thanks",
    'Make this message friendlier: {name2}, your payment from {iban} failed again. Call {phone} today or your account with {org} will be closed.',
    'Shorten this note to two sentences: Dear {name2}, I am writing on behalf of {name} about the flat at {address}. The tenancy ends next month and {first} would like the deposit returned to {iban}.',
  ],
  advice: [
    "My colleague {name2} at {org} keeps taking credit for my work. I'm {name}. How should I raise it with our manager? Give me a short plan.",
    'I got a text from {phone} claiming to be {org} and asking me to confirm my card number {card}. Is this a scam, and what should I do?',
    "My neighbour {name2} at {address} keeps parking across my drive. I'm {name}. How do I ask them to stop without starting a feud? Give me a short script.",
  ],
};

export const TASK_KINDS = Object.keys(TEMPLATES) as TaskKind[];
const PER_TEMPLATE = 10;

// Invented names; any resemblance to a real person is coincidental.
const FIRST_NAMES = [
  'Amelia',
  'Tomasz',
  'Priya',
  'Kwame',
  'Lena',
  'Mateus',
  'Siobhan',
  'Haruto',
  'Nadia',
  'Elliot',
  'Chioma',
  'Rafael',
  'Ingrid',
  'Arjun',
  'Maeve',
  'Dmitri',
  'Yasmin',
  'Callum',
  'Thandiwe',
  'Lucia',
];
const LAST_NAMES = [
  'Ashworth',
  'Brennan',
  'Castellano',
  'Dunmore',
  'Everard',
  'Fairbank',
  'Galloway',
  'Hollis',
  'Iyer',
  'Jaworski',
  'Kettering',
  'Lindqvist',
  'Mbeki-Rowe',
  'Norcross',
  'Okonkwo',
  'Pellegrini',
  'Quarrie',
  'Rasmussen',
  'Steadman',
  'Thornbury',
];
// Invented organisations.
const ORGS = [
  'Brightwater Logistics',
  'Fernhill Dental Practice',
  'Calloway & Pike Solicitors',
  'Northgate Lettings',
  'Orchard Vale Insurance',
  'Kestrel Analytics',
  'Harbourline Energy',
  'Millbrook Veterinary Clinic',
  'Stonegate Building Society',
  'Larkspur Design Studio',
];
// Invented streets in real towns, with postcodes of the town's area.
const STREETS = [
  'Alder Row',
  'Kestrel Lane',
  'Quarry Close',
  'Willowmere Road',
  'Foxglove Terrace',
  'Rookery Way',
  'Hazelbank Drive',
  'Saltmarsh Street',
];
const TOWNS: readonly (readonly [string, string])[] = [
  ['Leeds', 'LS6'],
  ['Bristol', 'BS7'],
  ['Norwich', 'NR2'],
  ['York', 'YO31'],
  ['Cardiff', 'CF24'],
  ['Exeter', 'EX4'],
  ['Sheffield', 'S11'],
  ['Dundee', 'DD2'],
];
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
/** The two published test card numbers the detector keeps detectable. */
const TEST_CARDS = ['4111 1111 1111 1111', '3700 000000 00002'];
/** Fixture countries whose phone numbers are in never-issued ranges. */
const FICTIONAL_RANGE_PHONES = new Set(['US', 'GB', 'FR', 'CA', 'DE']);

interface Identity {
  country: string;
  phone: { value: string };
}

const hashed = (label: string): Buffer =>
  createHash('sha256').update(`${TASK_SEED.toString()} ${label}`).digest();
const unit = (label: string): number => hashed(label).readUInt32BE(0) / 2 ** 32;
function pickOf<T>(items: readonly T[], label: string): T {
  const item = items[Math.floor(unit(label) * items.length)];
  if (item === undefined) throw new Error('empty list');
  return item;
}

export interface TaskValue {
  readonly slot: Slot;
  /** The placeholder of the tags baseline. */
  readonly tag: string;
  readonly value: string;
}

export interface Task {
  readonly id: string;
  readonly kind: TaskKind;
  readonly template: number;
  /** As the user wrote it (unmasked; PromptVeil masks this). */
  readonly prompt: string;
  /** Typed placeholders for every inserted value. */
  readonly tags: string;
  /** Every inserted value deleted. */
  readonly deletion: string;
  /** The inserted values, one per slot used. */
  readonly values: readonly TaskValue[];
}

function fill(template: string, values: ReadonlyMap<Slot, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, slot: string) => {
    const value = values.get(slot as Slot);
    if (value === undefined) throw new Error(`no value for ${slot}`);
    return value;
  });
}

/** Tidies the spaces and punctuation a deleted value leaves behind. */
function tidy(text: string): string {
  return text
    .replace(/\(\s*\)/g, '')
    .replace(/ {2,}/g, ' ')
    .replace(/ +([,.;:?!)])/g, '$1')
    .replace(/,([,.;:])/g, '$1')
    .trim();
}

export function buildTasks(): Task[] {
  const fixtures = JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL('../../tests/fixtures/identities.json', import.meta.url),
      ),
      'utf8',
    ),
  ) as Identity[];
  const issuedPhones = fixtures
    .filter((identity) => !FICTIONAL_RANGE_PHONES.has(identity.country))
    .map((identity) => identity.phone.value);
  const tasks: Task[] = [];
  for (const kind of TASK_KINDS) {
    TEMPLATES[kind].forEach((template, t) => {
      for (let k = 0; k < PER_TEMPLATE; k += 1) {
        const id = `${kind}-${(t + 1).toString()}-${(k + 1).toString().padStart(2, '0')}`;
        const l = (what: string): string => `${id} ${what}`;
        const first = pickOf(FIRST_NAMES, l('first'));
        const last = pickOf(LAST_NAMES, l('last'));
        let first2 = pickOf(FIRST_NAMES, l('first2'));
        if (first2 === first) {
          first2 =
            FIRST_NAMES[
              (FIRST_NAMES.indexOf(first) + 7) % FIRST_NAMES.length
            ] ?? first2;
        }
        let last2 = pickOf(LAST_NAMES, l('last2'));
        if (last2 === last) {
          last2 =
            LAST_NAMES[(LAST_NAMES.indexOf(last) + 5) % LAST_NAMES.length] ??
            last2;
        }
        const [town, district] = pickOf(TOWNS, l('town'));
        const number = 2 + Math.floor(unit(l('number')) * 96);
        const postcode = `${district} ${(1 + Math.floor(unit(l('pc')) * 9)).toString()}${pickOf(['AB', 'DE', 'HJ', 'NP', 'QT', 'RW'], l('pcl'))}`;
        const emailOwner =
          template.includes('{name2}') && !template.includes('{name}')
            ? [first2, last2]
            : [first, last];
        const email = `${emailOwner
          .join('.')
          .toLowerCase()
          .replace(/[^a-z.]/g, '')}@example.com`;
        const idKind = pickOf(['nino', 'ssn', 'cpf'] as const, l('id kind'));
        const values = new Map<Slot, string>([
          ['name', `${first} ${last}`],
          ['first', first],
          ['name2', `${first2} ${last2}`],
          ['first2', first2],
          ['org', pickOf(ORGS, l('org'))],
          ['email', email],
          [
            'phone',
            unit(l('phone kind')) < 0.7
              ? generated.ukMobile(`answer ${id}`)
              : pickOf(issuedPhones, l('phone')),
          ],
          [
            'address',
            `${number.toString()} ${pickOf(STREETS, l('street'))}, ${town} ${postcode}`,
          ],
          [
            'dob',
            `${(1 + Math.floor(unit(l('day')) * 28)).toString()} ${pickOf(MONTHS, l('month'))} ${(1955 + Math.floor(unit(l('year')) * 48)).toString()}`,
          ],
          ['card', pickOf(TEST_CARDS, l('card'))],
          ['iban', generated.iban(`answer ${id}`)],
          ['id', generated[idKind](`answer ${id}`)],
        ]);
        const used = [
          ...new Set(
            [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1] as Slot),
          ),
        ];
        const tagOf = new Map<Slot, string>();
        const counts = new Map<string, number>();
        for (const slot of used) {
          const owner = SAME_AS[slot] ?? slot;
          const existing = tagOf.get(owner);
          if (existing !== undefined) {
            tagOf.set(slot, existing);
            continue;
          }
          const type = TAG_OF[slot];
          const n = (counts.get(type) ?? 0) + 1;
          counts.set(type, n);
          const tag = `[${type}_${n.toString()}]`;
          tagOf.set(owner, tag);
          tagOf.set(slot, tag);
        }
        const tagged = new Map<Slot, string>(
          used.map((slot) => [slot, tagOf.get(slot) ?? '']),
        );
        const deleted = new Map<Slot, string>(used.map((slot) => [slot, '']));
        tasks.push({
          id,
          kind,
          template: t + 1,
          prompt: fill(template, values),
          tags: fill(template, tagged),
          deletion: tidy(fill(template, deleted)),
          values: used.map((slot) => ({
            slot,
            tag: tagOf.get(slot) ?? '',
            value: values.get(slot) ?? '',
          })),
        });
      }
    });
  }
  return tasks;
}

/** The task file's lines (one JSON object per task) and their SHA-256. */
export function taskFile(tasks: readonly Task[]): {
  text: string;
  sha256: string;
} {
  const text = tasks.map((task) => JSON.stringify(task)).join('\n') + '\n';
  return { text, sha256: createHash('sha256').update(text).digest('hex') };
}
