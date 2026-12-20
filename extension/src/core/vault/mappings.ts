/**
 * Mappings repository: one real value and its stand-in per conversation.
 * Real values are stored only encrypted; they are found by realHash and
 * decrypted only in memory (loadConversation).
 */
import type { CountryCode } from '@/src/shared/country.ts';
import type {
  DetectionSource,
  EntitySubtype,
  EntityType,
  Mapping,
} from '@/src/shared/entities.ts';
import type { SiteId } from '@/src/shared/settings.ts';
import {
  decryptReal,
  encryptReal,
  randomDateOffsetDays,
  realHash,
  type RecordBinding,
} from './crypto.ts';
import { requestResult, withTransaction } from './db.ts';
import { VaultError } from './errors.ts';
import { normaliseStandIn } from './normalise.ts';
import { isConversationRecord, isMappingRecord } from './records.ts';
import { INDEX, STORE } from './schema.ts';
import { namePartPairs, siteKeysOf, siteRecordOf } from './site.ts';
import type {
  ConversationRecord,
  ConversationStatus,
  VaultKeys,
} from './types.ts';

export interface VaultContext {
  db: IDBDatabase;
  crypto: Crypto;
  keys: VaultKeys;
  now: () => number;
}

/** A real value as detected (plaintext; memory only). */
export interface RealValue {
  type: EntityType;
  subtype: EntitySubtype | null;
  country: CountryCode | null;
  value: string;
  /**
   * The value's vault normal form (normaliseReal), computed by the detection
   * code that found it; mappings are found by its hash.
   */
  normalised: string;
}

export interface NewConversation {
  id: string;
  site: SiteId;
  status: ConversationStatus;
}

/** A conversation record as created now (not stored yet). */
export function newConversationRecord(
  context: Pick<VaultContext, 'crypto' | 'now'>,
  input: NewConversation,
): ConversationRecord {
  const now = context.now();
  return {
    ...input,
    dateOffsetDays: randomDateOffsetDays(context.crypto),
    createdAt: now,
    lastUsedAt: now,
    mappingCount: 0,
  };
}

/** Returns the conversation, creating it if it does not exist yet. */
export async function createConversation(
  context: VaultContext,
  input: NewConversation,
): Promise<ConversationRecord> {
  const now = context.now();
  const record: ConversationRecord = {
    ...input,
    dateOffsetDays: randomDateOffsetDays(context.crypto),
    createdAt: now,
    lastUsedAt: now,
    mappingCount: 0,
  };
  return withTransaction(
    context.db,
    [STORE.conversations],
    'readwrite',
    async (transaction) => {
      const store = transaction.objectStore(STORE.conversations);
      const existing: unknown = await requestResult(store.get(input.id));
      if (existing !== undefined) {
        if (!isConversationRecord(existing)) {
          throw new VaultError('corrupt-record');
        }
        return existing;
      }
      await requestResult(store.add(record));
      return record;
    },
  );
}

/** The keyed lookup hash of a real value in a conversation (see crypto.ts). */
export async function hashOf(
  context: VaultContext,
  conversationId: string,
  real: RealValue,
): Promise<string> {
  return realHash(context.crypto, context.keys.lookup, {
    conversationId,
    type: real.type,
    subtype: real.subtype,
    normalised: real.normalised,
  });
}

/** Marks the conversation as used now; `delta` new mappings. */
async function touchConversation(
  transaction: IDBTransaction,
  conversationId: string,
  now: number,
  delta: number,
): Promise<void> {
  const store = transaction.objectStore(STORE.conversations);
  const conversation: unknown = await requestResult(store.get(conversationId));
  if (conversation === undefined) throw new VaultError('no-conversation');
  if (!isConversationRecord(conversation)) {
    throw new VaultError('corrupt-record');
  }
  await requestResult(
    store.put({
      ...conversation,
      lastUsedAt: now,
      mappingCount: conversation.mappingCount + delta,
    }),
  );
}

/**
 * The conversation's mapping for this real value, or null. A hit counts as a
 * reuse (hitCount + 1) and marks the conversation as used.
 */
export async function findByReal(
  context: VaultContext,
  conversationId: string,
  real: RealValue,
): Promise<Mapping | null> {
  const hash = await hashOf(context, conversationId, real);
  const now = context.now();
  return withTransaction(
    context.db,
    [STORE.mappings, STORE.conversations],
    'readwrite',
    async (transaction) => {
      const store = transaction.objectStore(STORE.mappings);
      const found: unknown = await requestResult(
        store.index(INDEX.mappingsByConvRealHash).get([conversationId, hash]),
      );
      if (found === undefined) return null;
      if (!isMappingRecord(found)) throw new VaultError('corrupt-record');
      const reused: Mapping = { ...found, hitCount: found.hitCount + 1 };
      await requestResult(store.put(reused));
      await touchConversation(transaction, conversationId, now, 0);
      return reused;
    },
  );
}

/** Whether a stand-in (in any separator or case form) is already used in the conversation. */
export async function isStandInTaken(
  context: VaultContext,
  conversationId: string,
  surrogate: string,
): Promise<boolean> {
  return withTransaction(
    context.db,
    [STORE.mappings],
    'readonly',
    async (transaction) => {
      const count = await requestResult(
        transaction
          .objectStore(STORE.mappings)
          .index(INDEX.mappingsByConvSurrogate)
          .count([conversationId, normaliseStandIn(surrogate)]),
      );
      return count > 0;
    },
  );
}

export interface NewMapping {
  conversationId: string;
  real: RealValue;
  /** The stand-in exactly as it will be sent. */
  surrogate: string;
  /**
   * The stand-in's normal form under the real value's rules (normaliseReal).
   * When given, a stand-in equal to a real value already stored for the
   * conversation (same type and subtype) counts as taken (TR-S3); it is
   * found by hash, so no real value is decrypted.
   */
  surrogateNormalised?: string;
  /** Stand-in-side forms only. */
  variants: readonly string[];
  locale: string | null;
  parentId: string | null;
  source: DetectionSource;
  confidence: number;
}

export type InsertResult =
  | { status: 'inserted'; mapping: Mapping }
  /** The value was stored meanwhile (e.g. by another tab); that mapping is reused. */
  | { status: 'existing'; mapping: Mapping }
  /**
   * The stand-in is already used for another value, or equals a stored real
   * value; generate another one.
   */
  | { status: 'surrogate-taken' };

export function mappingBinding(mapping: {
  id: string;
  conversationId: string;
  type: EntityType;
  subtype: EntitySubtype | null;
}): RecordBinding {
  return {
    store: 'mappings',
    recordId: mapping.id,
    conversationId: mapping.conversationId,
    type: mapping.type,
    subtype: mapping.subtype,
  };
}

/**
 * Stores a new mapping and counts it on its conversation (which must exist).
 * Two concurrent inserts of one real value end with one mapping: the unique
 * index rejects the second, which then returns the first as `existing`.
 */
export async function insertMapping(
  context: VaultContext,
  input: NewMapping,
): Promise<InsertResult> {
  const { real, conversationId } = input;
  const id = context.crypto.randomUUID();
  const now = context.now();
  const mapping: Mapping = {
    id,
    conversationId,
    type: real.type,
    subtype: real.subtype,
    country: real.country,
    locale: input.locale,
    realHash: await hashOf(context, conversationId, real),
    realEnc: await encryptReal(
      context.crypto,
      context.keys.enc,
      { value: real.value, normalised: real.normalised },
      mappingBinding({
        id,
        conversationId,
        type: real.type,
        subtype: real.subtype,
      }),
    ),
    surrogate: input.surrogate,
    surrogateNorm: normaliseStandIn(input.surrogate),
    variants: [...input.variants],
    parentId: input.parentId,
    source: input.source,
    confidence: input.confidence,
    createdAt: now,
    hitCount: 0,
  };
  // Hashed before the transaction: Web Crypto would let it commit early.
  const surrogateHash =
    input.surrogateNormalised === undefined
      ? null
      : await hashOf(context, conversationId, {
          ...real,
          normalised: input.surrogateNormalised,
        });
  try {
    const added = await withTransaction(
      context.db,
      [STORE.mappings, STORE.conversations],
      'readwrite',
      async (transaction) => {
        const mappings = transaction.objectStore(STORE.mappings);
        if (surrogateHash !== null) {
          const clashes = await requestResult(
            mappings
              .index(INDEX.mappingsByConvRealHash)
              .count([conversationId, surrogateHash]),
          );
          if (clashes > 0) return false;
        }
        await touchConversation(transaction, conversationId, now, 1);
        await requestResult(mappings.add(mapping));
        return true;
      },
    );
    if (!added) return { status: 'surrogate-taken' };
    return { status: 'inserted', mapping };
  } catch (error) {
    if (!(error instanceof VaultError) || error.code !== 'constraint') {
      throw error;
    }
    const existing = await findByReal(context, conversationId, real);
    if (existing !== null) return { status: 'existing', mapping: existing };
    if (await isStandInTaken(context, conversationId, input.surrogate)) {
      return { status: 'surrogate-taken' };
    }
    throw error;
  }
}

/** A mapping with its real value decrypted (memory only). */
export interface RestoreEntry {
  mappingId: string;
  type: EntityType;
  subtype: EntitySubtype | null;
  country: CountryCode | null;
  surrogate: string;
  variants: readonly string[];
  locale: string | null;
  parentId: string | null;
  real: string;
  /** The real value's normal form (stored with it, encrypted). */
  normalised: string;
}

export interface LoadedConversation {
  entries: RestoreEntry[];
  /** Records that were malformed or failed authentication; never shown. */
  failed: number;
}

/** Decrypts every mapping of a conversation into memory. */
export async function loadConversation(
  context: VaultContext,
  conversationId: string,
): Promise<LoadedConversation> {
  const records = await withTransaction(
    context.db,
    [STORE.mappings],
    'readonly',
    (transaction) =>
      requestResult<unknown[]>(
        transaction
          .objectStore(STORE.mappings)
          .index(INDEX.mappingsByConversation)
          .getAll(conversationId),
      ),
  );
  const entries: RestoreEntry[] = [];
  let failed = 0;
  for (const record of records) {
    if (!isMappingRecord(record) || record.conversationId !== conversationId) {
      failed += 1;
      continue;
    }
    let real: string;
    let normalised: string;
    try {
      ({ value: real, normalised } = await decryptReal(
        context.crypto,
        context.keys.enc,
        record.realEnc,
        mappingBinding(record),
      ));
    } catch (error) {
      // Counted in `failed`; any other kind of error is not expected here.
      if (error instanceof VaultError && error.code === 'decrypt-failed') {
        failed += 1;
        continue;
      }
      throw error;
    }
    entries.push({
      mappingId: record.id,
      type: record.type,
      subtype: record.subtype,
      country: record.country,
      surrogate: record.surrogate,
      variants: record.variants,
      locale: record.locale,
      parentId: record.parentId,
      real,
      normalised,
    });
  }
  return { entries, failed };
}

/** What a stand-in from another conversation stands for (memory only). */
export type ForeignStandIn =
  | {
      readonly status: 'match';
      readonly type: EntityType;
      readonly subtype: EntitySubtype | null;
      /** The stand-in as stored (the form the site received). */
      readonly surrogate: string;
      readonly variants: readonly string[];
      readonly real: string;
      readonly normalised: string;
      /**
       * A single name part found by its site record (schema version 4):
       * `surrogate` is the stand-in part, `real` the person's real part.
       */
      readonly part: boolean;
    }
  /** Stored for different real values in different conversations. */
  | { readonly status: 'ambiguous' }
  | { readonly status: 'none' };

/**
 * Stand-ins the AI repeats outside their conversation (e.g. from its
 * memory): each text is looked up by its stand-in normal form in the
 * other conversations of the same site (index by_surrogate, schema
 * version 2). Only the records found are decrypted; a stand-in is
 * resolved only when every record found decrypts to one real value (same
 * type and normal form), else it is ambiguous. Records that fail to
 * decrypt are left out and counted.
 */
export async function findForeignStandIns(
  context: VaultContext,
  site: SiteId,
  conversationId: string,
  texts: readonly string[],
): Promise<{ results: ForeignStandIn[]; failed: number }> {
  const norms = texts.map((text) => normaliseStandIn(text));
  const found = await withTransaction(
    context.db,
    [STORE.mappings],
    'readonly',
    (transaction) => {
      const index = transaction
        .objectStore(STORE.mappings)
        .index(INDEX.mappingsBySurrogate);
      return Promise.all(
        norms.map((norm) =>
          norm === ''
            ? Promise.resolve([])
            : requestResult<unknown[]>(index.getAll(norm)),
        ),
      );
    },
  );
  const prefix = `${site}:`;
  let failed = 0;
  const results: ForeignStandIn[] = [];
  for (const [i, records] of found.entries()) {
    const candidates = records.filter(
      (record): record is Mapping =>
        isMappingRecord(record) &&
        record.conversationId.startsWith(prefix) &&
        record.conversationId !== conversationId &&
        record.surrogateNorm === norms[i],
    );
    const reals = new Map<string, RestoreEntry>();
    for (const record of candidates) {
      try {
        const { value, normalised } = await decryptReal(
          context.crypto,
          context.keys.enc,
          record.realEnc,
          mappingBinding(record),
        );
        reals.set(JSON.stringify([record.type, record.subtype, normalised]), {
          mappingId: record.id,
          type: record.type,
          subtype: record.subtype,
          country: record.country,
          surrogate: record.surrogate,
          variants: record.variants,
          locale: record.locale,
          parentId: record.parentId,
          real: value,
          normalised,
        });
      } catch (error) {
        if (error instanceof VaultError && error.code === 'decrypt-failed') {
          failed += 1;
          continue;
        }
        throw error;
      }
    }
    const [only] = reals.values();
    if (reals.size > 1) results.push({ status: 'ambiguous' });
    else if (only === undefined) {
      const text = texts[i] ?? '';
      if (!PART_SHAPE.test(text)) {
        results.push({ status: 'none' });
        continue;
      }
      const part = await findSitePart(context, site, text);
      failed += part.failed;
      results.push(part.result);
    } else {
      results.push({
        status: 'match',
        type: only.type,
        subtype: only.subtype,
        surrogate: only.surrogate,
        variants: only.variants,
        real: only.real,
        normalised: only.normalised,
        part: false,
      });
    }
  }
  return { results, failed };
}

/** A single capitalised word: the shape of a stand-in name part. */
const PART_SHAPE = /^\p{Lu}[\p{Ll}\p{M}'’-]+$/u;

/**
 * A single name part by its stand-in (P8.4 part B, owner decision 1a): the
 * site's part records with this stand-in part (index by_surrogate, schema
 * version 4). Resolved only when exactly one record matches and it is
 * active (the part stands for one real part on the site, whatever the
 * number of its persons); the real part is read from one of its person's
 * mappings and checked against the record's keyed hash, so a part is never
 * guessed.
 */
async function findSitePart(
  context: VaultContext,
  site: SiteId,
  standIn: string,
): Promise<{ result: ForeignStandIn; failed: number }> {
  const none = { result: { status: 'none' } as const, failed: 0 };
  const records = (
    await withTransaction(
      context.db,
      [STORE.siteStandIns],
      'readonly',
      (transaction) =>
        requestResult<unknown[]>(
          transaction
            .objectStore(STORE.siteStandIns)
            .index(INDEX.siteStandInsBySurrogate)
            .getAll(standIn),
        ),
    )
  )
    .map((record) => siteRecordOf(record))
    .filter(
      (record) =>
        record !== null && record.kind === 'part' && record.site === site,
    );
  const [record] = records;
  if (record === undefined || record === null) return none;
  if (records.length > 1 || record.status !== 'active') {
    return { result: { status: 'ambiguous' }, failed: 0 };
  }
  let failed = 0;
  for (const personHash of record.personHashes) {
    const mappings = await withTransaction(
      context.db,
      [STORE.mappings],
      'readonly',
      (transaction) =>
        requestResult<unknown[]>(
          transaction
            .objectStore(STORE.mappings)
            .index(INDEX.mappingsBySiteHash)
            .getAll(personHash),
        ),
    );
    for (const mapping of mappings) {
      if (
        !isMappingRecord(mapping) ||
        mapping.type !== 'PERSON' ||
        !mapping.conversationId.startsWith(`${site}:`)
      ) {
        continue;
      }
      let value: string;
      let normalised: string;
      try {
        ({ value, normalised } = await decryptReal(
          context.crypto,
          context.keys.enc,
          mapping.realEnc,
          mappingBinding(mapping),
        ));
      } catch (error) {
        if (error instanceof VaultError && error.code === 'decrypt-failed') {
          failed += 1;
          continue;
        }
        throw error;
      }
      const pair = namePartPairs(
        { type: 'PERSON', normalised },
        mapping.variants,
      ).find(([, part]) => part.toLowerCase() === standIn.toLowerCase());
      if (pair === undefined) continue;
      const [realPart] = pair;
      const keys = await siteKeysOf(
        context,
        site,
        { type: 'PERSON', subtype: null, normalised: realPart },
        [],
      );
      if (keys.value !== record.siteHash) continue;
      // The part as the user wrote it in the whole name, else capitalised.
      const written =
        value.split(/\s+/u).find((word) => word.toLowerCase() === realPart) ??
        realPart.charAt(0).toUpperCase() + realPart.slice(1);
      return {
        result: {
          status: 'match',
          type: 'PERSON',
          subtype: null,
          surrogate: record.surrogate,
          variants: [],
          real: written,
          normalised: realPart,
          part: true,
        },
        failed,
      };
    }
  }
  return { result: { status: 'none' }, failed };
}
