/**
 * The user's concepts (FB-1.4, src/core/concepts/types.ts) in the vault's
 * custom-terms store, next to the value rules, as records of their own kind
 * (`kind: 'concept'`). A concept's label, description, keywords, examples,
 * action and stand-in phrase can be confidential, so all of them are
 * encrypted together (AES-GCM bound to the record id); only the profile
 * and the time are readable. The unique term hash every record of the
 * store carries is a keyed hash of the record id, so it tells nothing.
 *
 * Sharing the store means delete-all and the vault's key handling cover
 * concepts with no schema change; listPolicies leaves these records out.
 */
import type { EncryptedValue } from '@/src/shared/entities.ts';
import {
  isConceptAction,
  type Concept,
  type NewConcept,
} from '../concepts/types.ts';
import { decryptReal, encryptReal, type RecordBinding } from './crypto.ts';
import { requestResult, withTransaction } from './db.ts';
import { encodeFields, toBase64 } from './encoding.ts';
import { VaultError } from './errors.ts';
import type { VaultContext } from './mappings.ts';
import { STORE } from './schema.ts';

const CONCEPT_TAG = 'pv-concept/1';

export interface ConceptRecord {
  id: string;
  kind: 'concept';
  conceptEnc: EncryptedValue;
  termHash: string;
  profile: string | null;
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

/** True for a record of this kind (whatever else it holds). */
export function isConceptKind(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>).kind === 'concept'
  );
}

export function isConceptRecord(value: unknown): value is ConceptRecord {
  if (!isConceptKind(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'string' &&
    isEncrypted(record.conceptEnc) &&
    typeof record.termHash === 'string' &&
    (record.profile === null || typeof record.profile === 'string') &&
    typeof record.createdAt === 'number'
  );
}

function binding(id: string): RecordBinding {
  return {
    store: STORE.customTerms,
    recordId: id,
    conversationId: null,
    type: 'CONCEPT',
    subtype: null,
  };
}

/** The encrypted part: everything but the id, profile and time. */
type Body = Omit<NewConcept, 'profile'>;

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

function parseBody(text: string): Body {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new VaultError('corrupt-record');
  }
  if (typeof value !== 'object' || value === null) {
    throw new VaultError('corrupt-record');
  }
  const body = value as Record<string, unknown>;
  if (
    typeof body.label !== 'string' ||
    typeof body.description !== 'string' ||
    !isStrings(body.keywords) ||
    !isStrings(body.examples) ||
    !isConceptAction(body.action) ||
    typeof body.standIn !== 'string'
  ) {
    throw new VaultError('corrupt-record');
  }
  return {
    label: body.label,
    description: body.description,
    keywords: body.keywords,
    examples: body.examples,
    action: body.action,
    standIn: body.standIn,
  };
}

async function hashOf(context: VaultContext, id: string): Promise<string> {
  const mac = await context.crypto.subtle.sign(
    'HMAC',
    context.keys.lookup,
    encodeFields([CONCEPT_TAG, id]),
  );
  return toBase64(new Uint8Array(mac));
}

export interface LoadedConcepts {
  readonly concepts: Concept[];
  /** Records that failed to decrypt or had another shape (left out). */
  readonly failed: number;
}

/** Every concept, decrypted (memory only), oldest first. */
export async function listConcepts(
  context: VaultContext,
): Promise<LoadedConcepts> {
  const records = await withTransaction(
    context.db,
    [STORE.customTerms],
    'readonly',
    async (transaction) =>
      requestResult(transaction.objectStore(STORE.customTerms).getAll()),
  );
  const concepts: Concept[] = [];
  let failed = 0;
  for (const record of records) {
    if (!isConceptKind(record)) continue;
    if (!isConceptRecord(record)) {
      failed += 1;
      continue;
    }
    try {
      const plain = await decryptReal(
        context.crypto,
        context.keys.enc,
        record.conceptEnc,
        binding(record.id),
      );
      concepts.push({
        ...parseBody(plain.value),
        id: record.id,
        profile: record.profile,
        createdAt: record.createdAt,
      });
    } catch (error) {
      if (!(error instanceof VaultError)) throw error;
      failed += 1;
    }
  }
  concepts.sort((a, b) => a.createdAt - b.createdAt);
  return { concepts, failed };
}

/**
 * Stores a concept: a new one, or (with `id`) a change to that one, which
 * keeps its id and time. Returns the id.
 */
export async function saveConcept(
  context: VaultContext,
  input: NewConcept,
  id?: string,
): Promise<string> {
  const recordId = id ?? context.crypto.randomUUID();
  const body: Body = {
    label: input.label,
    description: input.description,
    keywords: [...input.keywords],
    examples: [...input.examples],
    action: input.action,
    standIn: input.standIn,
  };
  // Web Crypto runs before the transaction (awaiting it inside would let
  // the transaction commit early).
  const termHash = await hashOf(context, recordId);
  const conceptEnc = await encryptReal(
    context.crypto,
    context.keys.enc,
    { value: JSON.stringify(body), normalised: '' },
    binding(recordId),
  );
  return withTransaction(
    context.db,
    [STORE.customTerms],
    'readwrite',
    async (transaction) => {
      const store = transaction.objectStore(STORE.customTerms);
      const earlier: unknown = await requestResult(store.get(recordId));
      if (id !== undefined && !isConceptRecord(earlier)) {
        throw new VaultError('corrupt-record');
      }
      const record: ConceptRecord = {
        id: recordId,
        kind: 'concept',
        conceptEnc,
        termHash,
        profile: input.profile,
        createdAt: isConceptRecord(earlier) ? earlier.createdAt : context.now(),
      };
      await requestResult(store.put(record));
      return recordId;
    },
  );
}

/** Deletes a concept; true when it existed. */
export async function removeConcept(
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
      if (!isConceptRecord(existing)) return false;
      await requestResult(store.delete(id));
      return true;
    },
  );
}
