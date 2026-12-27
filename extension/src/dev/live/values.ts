/**
 * Fictional values for one assisted live run (development builds): people
 * from the shipped British name lists (given and family names that are not
 * ordinary words, combinations not on the public-name list), two
 * organisations, two emails at a reserved domain and a UK mobile number in
 * the 07400 range. New each run, in memory only. Pure: the caller passes
 * the random bytes and the loaded lists.
 */

export interface Person {
  readonly given: string;
  readonly family: string;
  readonly full: string;
}

export interface RunValues {
  readonly id: string;
  readonly people: readonly [Person, Person];
  readonly org: string;
  readonly org2: string;
  readonly email: string;
  readonly email2: string;
  readonly phone: string;
  /** Every real value, for the audit (whole values only). */
  readonly real: readonly string[];
}

export interface ValueLists {
  /** The shipped name index (public/data/names.json). */
  readonly index: {
    readonly locales: readonly string[];
    readonly groups: Readonly<Record<string, string>>;
  };
  /** Ordinary and common words (lower case). */
  readonly ordinary: ReadonlySet<string>;
  /** Public people (public-names.json keys). */
  readonly publicPeople: ReadonlySet<string>;
}

const capital = (word: string): string =>
  word.charAt(0).toUpperCase() + word.slice(1);

const SECTORS = ['Logistics', 'Textiles', 'Analytics', 'Engineering'];

/** Draws whole numbers below n from `random`, cycling through its bytes. */
function drawer(random: Uint8Array): (n: number) => number {
  let cursor = 0;
  return (n) => {
    const a = random[cursor % random.length] ?? 0;
    const b = random[(cursor + 1) % random.length] ?? 0;
    cursor += 2;
    return ((a << 8) + b + cursor * 131) % n;
  };
}

export function createRunValues(
  random: Uint8Array,
  lists: ValueLists,
): RunValues {
  if (random.length < 8) throw new RangeError('need 8 random bytes or more');
  const next = drawer(random);
  const bit = 1 << lists.index.locales.indexOf('en_GB');
  const given: string[] = [];
  const family: string[] = [];
  for (const [masks, names] of Object.entries(lists.index.groups)) {
    const [female = 0, male = 0, , fam = 0] = masks.split(',').map(Number);
    for (const name of names.split('|')) {
      if (!/^[a-z]{5,10}$/.test(name) || lists.ordinary.has(name)) continue;
      if ((female & bit) !== 0 || (male & bit) !== 0) given.push(name);
      else if ((fam & bit) !== 0) family.push(name);
    }
  }
  if (given.length === 0 || family.length === 0) {
    throw new Error('the name lists hold no usable British names');
  }
  const person = (taken: ReadonlySet<string>): Person => {
    for (;;) {
      const g = given[next(given.length)] ?? '';
      const f = family[next(family.length)] ?? '';
      if (taken.has(g) || taken.has(f)) continue;
      if (lists.publicPeople.has(`${g} ${f}`)) continue;
      return {
        given: capital(g),
        family: capital(f),
        full: `${capital(g)} ${capital(f)}`,
      };
    }
  };
  const first = person(new Set());
  const second = person(
    new Set([first.given.toLowerCase(), first.family.toLowerCase()]),
  );
  const orgName = (): string =>
    `${capital(family[next(family.length)] ?? '')} ${SECTORS[next(SECTORS.length)] ?? 'Logistics'}`;
  const digits = (count: number): string =>
    Array.from({ length: count }, () => next(10).toString()).join('');
  const id = Array.from(random.subarray(0, 3), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  const address = (): string =>
    `${given[next(given.length)] ?? ''}.${family[next(family.length)] ?? ''}${digits(3)}@example.org`;
  const email = address();
  const email2 = address();
  const phone = `07400 ${digits(6)}`;
  const org = orgName();
  const org2 = orgName();
  return {
    id,
    people: [first, second],
    org,
    org2,
    email,
    email2,
    phone,
    real: [first.full, second.full, org, org2, email, email2, phone],
  };
}
