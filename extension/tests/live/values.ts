/**
 * Fictional values for one live run, new each run, in memory only: people
 * made from the shipped British name lists (given and family names that
 * are not ordinary words, combinations not on the public-name list), an
 * organisation, an email at a reserved domain and a UK mobile number.
 * Every real value is registered for the run's audit.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generated, setRound } from '../e2e/support/values.ts';

const read = (path: string): unknown =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8'),
  ) as unknown;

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

const capital = (word: string): string =>
  word.charAt(0).toUpperCase() + word.slice(1);

export function runValues(): RunValues {
  const seed = randomBytes(16);
  let cursor = 0;
  const next = (n: number): number => {
    const byte = (seed[cursor % seed.length] ?? 0) + cursor * 131;
    cursor += 1;
    return byte % n;
  };
  const index = read('../../public/data/names.json') as {
    locales: string[];
    groups: Record<string, string>;
  };
  const bit = 1 << index.locales.indexOf('en_GB');
  const ordinary = new Set([
    ...(
      read('../../public/lists/ordinary-words.json') as {
        words: { en: string[] };
      }
    ).words.en,
    ...(
      read('../../public/lists/common-words.json') as {
        words: { en: string[] };
      }
    ).words.en,
  ]);
  const publicPeople = new Set(
    (read('../../public/lists/public-names.json') as { people: string[] })
      .people,
  );
  const given: string[] = [];
  const family: string[] = [];
  for (const [masks, names] of Object.entries(index.groups)) {
    const [female = 0, male = 0, , fam = 0] = masks.split(',').map(Number);
    for (const name of names.split('|')) {
      if (!/^[a-z]{5,10}$/.test(name) || ordinary.has(name)) continue;
      if ((female & bit) !== 0 || (male & bit) !== 0) given.push(name);
      else if ((fam & bit) !== 0) family.push(name);
    }
  }
  const person = (taken: ReadonlySet<string>): Person => {
    for (;;) {
      const g = given[next(given.length)] ?? 'imogen';
      const f = family[next(family.length)] ?? 'thackeray';
      const full = `${g} ${f}`;
      if (taken.has(g) || taken.has(f) || publicPeople.has(full)) continue;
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
  const sectors = ['Logistics', 'Textiles', 'Analytics', 'Engineering'];
  const orgName = (): string =>
    `${capital(family[next(family.length)] ?? 'corvane')} ${sectors[next(sectors.length)] ?? 'Logistics'}`;
  const id = seed.subarray(0, 3).toString('hex');
  setRound(1 + (seed.readUInt16BE(4) % 50_000));
  const email = generated.email(`live ${id}`);
  const email2 = generated.email(`live second ${id}`);
  const phone = generated.ukMobile(`live ${id}`);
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
