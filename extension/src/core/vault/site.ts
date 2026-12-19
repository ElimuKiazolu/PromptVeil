/**
 * Consistent stand-ins per site (P8.4, owner-approved): the AI's memory and
 * cross-chat references stay usable when one real value gets the same
 * stand-in in every conversation of a site.
 *
 * Store `siteStandIns` (schema version 3), keyed by siteHash (crypto.ts:
 * HMAC over site, type, subtype and normal form):
 * - kind 'value': the stand-in a real value got first on the site (the
 *   earliest mapping; owner decision 2a). Offered to every later
 *   conversation; a conversation where it does not fit (TR-S3) gets its own.
 * - kind 'part': a single name part of a PERSON ("priya" → "Aliza"), so a
 *   part typed alone in another chat gets the person's stand-in part. A
 *   part two people share with different stand-in parts is 'ambiguous' and
 *   never offered.
 * Records hold stand-in-side text and keyed hashes only, never real text.
 * Ready for user-chosen stand-ins (FB-3): such a choice replaces a record.
 */
import type { EntitySubtype, EntityType } from '@/src/shared/entities.ts';
import type { SiteId } from '@/src/shared/settings.ts';
import { siteHash } from './crypto.ts';
import { requestResult } from './db.ts';
import { VaultError } from './errors.ts';
import type { RealValue, VaultContext } from './mappings.ts';

export interface SiteStandIn {
  siteHash: string;
  site: SiteId;
  kind: 'value' | 'part';
  status: 'active' | 'ambiguous';
  type: EntityType;
  subtype: EntitySubtype | null;
  /** The stand-in as first sent (a part: the stand-in's part). */
  surrogate: string;
  /** Its stand-in-side variants (a PERSON stand-in's name parts). */
  variants: string[];
  locale: string | null;
  /** Parts: the siteHash of each person the part belongs to. */
  personHashes: string[];
  createdAt: number;
}

/** What a new value is offered: the site's stand-in for it. */
export interface SiteCandidate {
  standIn: string;
  variants: string[];
  locale: string | null;
}

const SITES: readonly SiteId[] = ['chatgpt', 'claude', 'gemini'];

/** The site of a conversation ID ("claude:…", "chatgpt:pending:…"). */
export function siteOf(conversationId: string): SiteId | null {
  const prefix = conversationId.split(':', 1)[0] ?? '';
  return SITES.find((site) => site === prefix) ?? null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export function isSiteStandIn(value: unknown): value is SiteStandIn {
  return (
    isObject(value) &&
    typeof value.siteHash === 'string' &&
    SITES.some((site) => site === value.site) &&
    (value.kind === 'value' || value.kind === 'part') &&
    (value.status === 'active' || value.status === 'ambiguous') &&
    typeof value.type === 'string' &&
    (value.subtype === null || typeof value.subtype === 'string') &&
    typeof value.surrogate === 'string' &&
    Array.isArray(value.variants) &&
    value.variants.every((variant) => typeof variant === 'string') &&
    (value.locale === null || typeof value.locale === 'string') &&
    Array.isArray(value.personHashes) &&
    value.personHashes.every((hash) => typeof hash === 'string') &&
    typeof value.createdAt === 'number'
  );
}

/** A stored record, or null; a malformed one is corrupt. */
export function siteRecordOf(value: unknown): SiteStandIn | null {
  if (value === undefined) return null;
  if (!isSiteStandIn(value)) throw new VaultError('corrupt-record');
  return value;
}

/**
 * A PERSON's name parts paired with its stand-in's: the normal form (titles
 * removed, lower case, single spaces) split at spaces against the stand-in
 * parts, when both have two parts or more and the same number. Parts
 * shorter than two letters (initials) are left out.
 */
export function namePartPairs(
  real: Pick<RealValue, 'type' | 'normalised'>,
  standInParts: readonly string[],
): [string, string][] {
  if (real.type !== 'PERSON') return [];
  const parts = real.normalised.split(' ').filter((part) => part !== '');
  if (parts.length < 2 || parts.length !== standInParts.length) return [];
  const out: [string, string][] = [];
  for (const [index, part] of parts.entries()) {
    const standIn = standInParts[index];
    if (standIn === undefined || Array.from(part).length < 2) continue;
    if (Array.from(standIn).length < 2) continue;
    out.push([part, standIn]);
  }
  return out;
}

/** The keyed hashes of a value and of its name parts. */
export interface SiteKeys {
  value: string;
  parts: { hash: string; standIn: string }[];
}

export async function siteKeysOf(
  context: Pick<VaultContext, 'crypto' | 'keys'>,
  site: SiteId,
  real: Pick<RealValue, 'type' | 'subtype' | 'normalised'>,
  standInParts: readonly string[],
): Promise<SiteKeys> {
  const hash = (input: Pick<RealValue, 'type' | 'subtype' | 'normalised'>) =>
    siteHash(context.crypto, context.keys.lookup, { site, ...input });
  const [value, parts] = await Promise.all([
    hash(real),
    Promise.all(
      namePartPairs(real, standInParts).map(async ([part, standIn]) => ({
        hash: await hash({ type: 'PERSON', subtype: null, normalised: part }),
        standIn,
      })),
    ),
  ]);
  return { value, parts };
}

export interface SiteEntry {
  site: SiteId;
  type: EntityType;
  subtype: EntitySubtype | null;
  surrogate: string;
  variants: readonly string[];
  locale: string | null;
  keys: SiteKeys;
}

/**
 * Records a value's stand-in for its site, inside the caller's read-write
 * transaction: the first stand-in stored for a value stays the site's (the
 * earliest wins); each name part is added, or marked ambiguous when it
 * already stands for another stand-in part.
 */
export async function recordSiteStandIn(
  store: IDBObjectStore,
  entry: SiteEntry,
  now: number,
): Promise<void> {
  const current = siteRecordOf(
    await requestResult(store.get(entry.keys.value)),
  );
  if (current === null) {
    const record: SiteStandIn = {
      siteHash: entry.keys.value,
      site: entry.site,
      kind: 'value',
      status: 'active',
      type: entry.type,
      subtype: entry.subtype,
      surrogate: entry.surrogate,
      variants: [...entry.variants],
      locale: entry.locale,
      personHashes: [],
      createdAt: now,
    };
    await requestResult(store.add(record));
  }
  for (const part of entry.keys.parts) {
    const stored = siteRecordOf(await requestResult(store.get(part.hash)));
    if (stored === null) {
      const record: SiteStandIn = {
        siteHash: part.hash,
        site: entry.site,
        kind: 'part',
        status: 'active',
        type: 'PERSON',
        subtype: null,
        surrogate: part.standIn,
        variants: [],
        locale: entry.locale,
        personHashes: [entry.keys.value],
        createdAt: now,
      };
      await requestResult(store.add(record));
      continue;
    }
    // A whole single-word value keeps its own stand-in.
    if (stored.kind !== 'part') continue;
    const same = stored.surrogate.toLowerCase() === part.standIn.toLowerCase();
    const personHashes = stored.personHashes.includes(entry.keys.value)
      ? stored.personHashes
      : [...stored.personHashes, entry.keys.value];
    const status = same ? stored.status : 'ambiguous';
    if (status !== stored.status || personHashes !== stored.personHashes) {
      await requestResult(store.put({ ...stored, status, personHashes }));
    }
  }
}

/** The site's active stand-in for a value, if any. */
export function candidateOf(record: SiteStandIn | null): SiteCandidate | null {
  if (record?.status !== 'active') return null;
  return {
    standIn: record.surrogate,
    variants: [...record.variants],
    locale: record.locale,
  };
}
