/**
 * The user's per-value rules (src/core/policy/types.ts) in the vault's
 * custom-terms store (05 §2.5, present since schema version 1): one record
 * per value, scope and profile, found by a keyed hash so a new rule for the
 * same value replaces the old one. The value, and a chosen stand-in, are
 * encrypted like every real value (AES-GCM bound to the record); the hash
 * is HMAC(lookup, "pv-term/1", scope, profile, type, normal form), so the
 * store never shows which values it holds.
 *
 * The records keep 05 §2.5's fields and add `subtype`, `scope`, `profile`
 * and `standInEnc` (FB-1 and FB-3). The service worker decrypts them for a
 * tab of a site; nothing here is ever sent to a page.
 */
import {
  isEntitySubtype,
  isEntityType,
  type EncryptedValue,
  type EntitySubtype,
  type EntityType,
} from '@/src/shared/entities.ts';
import {
  isPolicyScope,
  type NewValuePolicy,
  type PolicyList,
  type PolicyMatch,
  type PolicyScope,
  type ValuePolicy,
} from '../policy/types.ts';
import { decryptReal, encryptReal, type RecordBinding } from './crypto.ts';
import { requestResult, withTransaction } from './db.ts';
import { encodeFields, toBase64 } from './encoding.ts';
import { VaultError } from './errors.ts';
import type { VaultContext } from './mappings.ts';
import { isConceptKind } from './concepts.ts';
import { INDEX, STORE } from './schema.ts';

const TERM_TAG = 'pv-term/1';
/** The chosen stand-in's ciphertext is bound to its own record id. */
const STAND_IN_SUFFIX = '#stand-in';

/** A custom-terms record as stored. */
export interface CustomTermRecord {
  id: string;
  list: PolicyList;
  termEnc: EncryptedValue;
  termHash: string;
  type: EntityType;
  subtype: EntitySubtype | null;
  /** 05 §2.5: whole words, case ignored ('word') or exact ('case'). */
  matchMode: PolicyMatch;
  scope: PolicyScope;
  profile: string | null;
  standInEnc: EncryptedValue | null;
  createdAt: number;
}

function isEncrypted(value: unknown): value is EncryptedValue {
  if (typeof value !== 'object' || value === null) return false;
  const { iv, ct } = value as Record<string, unknown>;
  return (
    Object.prototype.toString.call(iv) === '[object Uint8Array]' &&
    Object.prototype.toString.call(ct) === '[object ArrayBuffer]'
  );
}

export function isCustomTermRecord(value: unknown): value is CustomTermRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'string' &&
    (record.list === 'always_mask' || record.list === 'never_mask') &&
    isEncrypted(record.termEnc) &&
    typeof record.termHash === 'string' &&
    isEntityType(record.type) &&
    (record.subtype === null || isEntitySubtype(record.subtype)) &&
    (record.matchMode === 'word' || record.matchMode === 'case') &&
    isPolicyScope(record.scope) &&
    (record.profile === null || typeof record.profile === 'string') &&
    (record.standInEnc === null || isEncrypted(record.standInEnc)) &&
    typeof record.createdAt === 'number'
  );
}

function binding(
  id: string,
  type: EntityType,
  subtype: EntitySubtype | null,
): RecordBinding {
  return {
    store: STORE.customTerms,
    recordId: id,
    conversationId: null,
    type,
    subtype,
  };
}

async function termHash(
  context: VaultContext,
  input: Pick<NewValuePolicy, 'scope' | 'profile' | 'type' | 'normalised'>,
): Promise<string> {
  const mac = await context.crypto.subtle.sign(
    'HMAC',
    context.keys.lookup,
    encodeFields([
      TERM_TAG,
      input.scope,
      input.profile,
      input.type,
      input.normalised,
    ]),
  );
  return toBase64(new Uint8Array(mac));
}

export interface LoadedPolicies {
  readonly policies: ValuePolicy[];
  /** Records that failed to decrypt or had another shape (left out). */
  readonly failed: number;
}

/** Every rule, decrypted (memory only). */
export async function listPolicies(
  context: VaultContext,
): Promise<LoadedPolicies> {
  const records = await withTransaction(
    context.db,
    [STORE.customTerms],
    'readonly',
    async (transaction) =>
      requestResult(transaction.objectStore(STORE.customTerms).getAll()),
  );
  const policies: ValuePolicy[] = [];
  let failed = 0;
  for (const record of records) {
    // Concepts (FB-1.4) share the store; listConcepts reads them.
    if (isConceptKind(record)) continue;
    if (!isCustomTermRecord(record)) {
      failed += 1;
      continue;
    }
    try {
      const real = await decryptReal(
        context.crypto,
        context.keys.enc,
        record.termEnc,
        binding(record.id, record.type, record.subtype),
      );
      const standIn =
        record.standInEnc === null
          ? null
          : (
              await decryptReal(
                context.crypto,
                context.keys.enc,
                record.standInEnc,
                binding(
                  `${record.id}${STAND_IN_SUFFIX}`,
                  record.type,
                  record.subtype,
                ),
              )
            ).value;
      policies.push({
        id: record.id,
        list: record.list,
        type: record.type,
        subtype: record.subtype,
        value: real.value,
        normalised: real.normalised,
        scope: record.scope,
        profile: record.profile,
        standIn,
        match: record.matchMode,
        createdAt: record.createdAt,
      });
    } catch (error) {
      if (!(error instanceof VaultError)) throw error;
      failed += 1;
    }
  }
  return { policies, failed };
}

/**
 * Stores a rule; one for the same value, scope and profile is replaced
 * (whatever its list). Returns the new record's id.
 */
export async function savePolicy(
  context: VaultContext,
  input: NewValuePolicy,
): Promise<string> {
  if (input.list === 'never_mask' && input.standIn !== null) {
    throw new VaultError('corrupt-record');
  }
  const id = context.crypto.randomUUID();
  // Web Crypto runs before the transaction (awaiting it inside would let
  // the transaction commit early).
  const hash = await termHash(context, input);
  const termEnc = await encryptReal(
    context.crypto,
    context.keys.enc,
    { value: input.value, normalised: input.normalised },
    binding(id, input.type, input.subtype),
  );
  const standInEnc =
    input.standIn === null
      ? null
      : await encryptReal(
          context.crypto,
          context.keys.enc,
          { value: input.standIn, normalised: '' },
          binding(`${id}${STAND_IN_SUFFIX}`, input.type, input.subtype),
        );
  const record: CustomTermRecord = {
    id,
    list: input.list,
    termEnc,
    termHash: hash,
    type: input.type,
    subtype: input.subtype,
    matchMode: input.match,
    scope: input.scope,
    profile: input.profile,
    standInEnc,
    createdAt: context.now(),
  };
  await withTransaction(
    context.db,
    [STORE.customTerms],
    'readwrite',
    async (transaction) => {
      const store = transaction.objectStore(STORE.customTerms);
      const earlier: unknown = await requestResult(
        store.index(INDEX.customTermsByTermHash).getKey(hash),
      );
      if (typeof earlier === 'string')
        await requestResult(store.delete(earlier));
      await requestResult(store.add(record));
    },
  );
  return id;
}

/** Deletes a rule; true when it existed. */
export async function removePolicy(
  context: VaultContext,
  id: string,
): Promise<boolean> {
  return withTransaction(
    context.db,
    [STORE.customTerms],
    'readwrite',
    async (transaction) => {
      const store = transaction.objectStore(STORE.customTerms);
      const existing: unknown = await requestResult(store.get(id));
      // A concept (FB-1.4) shares the store; only removeConcept deletes it.
      if (existing === undefined || isConceptKind(existing)) return false;
      await requestResult(store.delete(id));
      return true;
    },
  );
}
