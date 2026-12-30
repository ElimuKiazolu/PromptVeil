/**
 * The vault as the service worker uses it: one database connection and one
 * key set per worker lifetime, opened on first use. MV3 stops idle workers;
 * a restarted worker simply opens again. If another context upgrades or
 * deletes the database, or the browser closes the connection, the cached
 * connection and keys are dropped and the next operation opens afresh.
 */
import type { Mapping } from '@/src/shared/entities.ts';
import type { SiteId } from '@/src/shared/settings.ts';
import {
  deleteExpired,
  type CleanupOptions,
  type CleanupResult,
} from './cleanup.ts';
import { deleteVaultDb, openVaultDb } from './db.ts';
import { VaultError } from './errors.ts';
import { ensureKeys, type KeyState } from './keys.ts';
import {
  createConversation,
  findByReal,
  findForeignStandIns,
  insertMapping,
  isStandInTaken,
  loadConversation,
  type ForeignStandIn,
  type InsertResult,
  type LoadedConversation,
  type NewConversation,
  type NewMapping,
  type RealValue,
  type VaultContext,
} from './mappings.ts';
import {
  commitMask,
  peekMask,
  prepareMask,
  type CommitEntry,
  type CommitResult,
  type PrepareRequest,
  type PrepareResult,
} from './mask.ts';
import { migrateConversation, type MigrationOutcome } from './migrate.ts';
import {
  listPolicies,
  removePolicy,
  savePolicy,
  type LoadedPolicies,
} from './policies.ts';
import type { NewValuePolicy } from '../policy/types.ts';
import type { NewConcept } from '../concepts/types.ts';
import {
  listConcepts,
  removeConcept,
  saveConcept,
  type LoadedConcepts,
} from './concepts.ts';
import {
  addLog,
  clearLogs,
  countLogs,
  listLogs,
  revealLog,
  type LogEntry,
  type LogFilter,
  type LogRow,
} from './log.ts';
import { backfillSiteStandIns } from './site-backfill.ts';
import type { Migration } from './schema.ts';
import type { ConversationRecord } from './types.ts';

export interface VaultDeps {
  idb: IDBFactory;
  crypto: Crypto;
  now?: () => number;
  /** Tests only: database name and migration steps. */
  name?: string;
  migrations?: readonly Migration[];
  blockedTimeoutMs?: number;
}

export interface VaultService {
  /** Opens the database and loads or creates the keys; reports `keys-lost` as a state. */
  ensureKeys(): Promise<KeyState>;
  createConversation(input: NewConversation): Promise<ConversationRecord>;
  findByReal(conversationId: string, real: RealValue): Promise<Mapping | null>;
  isStandInTaken(conversationId: string, surrogate: string): Promise<boolean>;
  insertMapping(input: NewMapping): Promise<InsertResult>;
  loadConversation(conversationId: string): Promise<LoadedConversation>;
  /** Stand-ins of other conversations of the site (see mappings.ts). */
  findForeignStandIns(
    site: SiteId,
    conversationId: string,
    texts: readonly string[],
  ): Promise<{ results: ForeignStandIn[]; failed: number }>;
  /** Masking, step 1: stored stand-ins and seeds (see mask.ts). */
  prepareMask(
    request: PrepareRequest,
  ): Promise<PrepareResult & { dateOffsetDays: number }>;
  /** Step 1 without writing (while the user types). */
  peekMask(
    conversationId: string,
    items: readonly RealValue[],
  ): Promise<PrepareResult>;
  /** Masking, step 2: stores generated stand-ins (see mask.ts). */
  commitMask(
    conversationId: string,
    entries: readonly CommitEntry[],
    reused?: readonly RealValue[],
  ): Promise<CommitResult>;
  /** Moves a pending chat to the ID the site assigned (see migrate.ts). */
  migrate(from: string, to: string): Promise<MigrationOutcome>;
  /** The user's per-value rules, decrypted (see policies.ts). */
  listPolicies(): Promise<LoadedPolicies>;
  /** Stores a rule (replacing one for the same value and scope); its id. */
  savePolicy(input: NewValuePolicy): Promise<string>;
  /** Deletes a rule; true when it existed. */
  removePolicy(id: string): Promise<boolean>;
  /** The user's concepts (FB-1.4), decrypted (see concepts.ts). */
  listConcepts(): Promise<LoadedConcepts>;
  /** Stores a new concept, or with `id` changes that one; its id. */
  saveConcept(input: NewConcept, id?: string): Promise<string>;
  /** Deletes a concept; true when it existed. */
  removeConcept(id: string): Promise<boolean>;
  /** The privacy log (see log.ts). */
  addLog(entry: LogEntry): Promise<void>;
  listLogs(filter?: LogFilter): Promise<LogRow[]>;
  clearLogs(): Promise<void>;
  countLogs(): Promise<number>;
  revealLog(id: number): Promise<{ standIn: string; real: string }[]>;
  /** Auto-delete (see cleanup.ts); works without keys. */
  deleteExpired(options: CleanupOptions): Promise<CleanupResult>;
  /**
   * Deletes the whole database (mappings, conversations, log, custom terms,
   * keys). The next operation opens a fresh one and creates new keys.
   */
  deleteDatabase(): Promise<void>;
  /** Closes the connection; the next operation opens it again. */
  close(): void;
}

export function createVaultService(deps: VaultDeps): VaultService {
  const now = deps.now ?? Date.now;
  let connection: Promise<IDBDatabase> | null = null;
  let keyState: Promise<KeyState> | null = null;
  // Bumped whenever the connection is dropped, so a result that arrives for
  // an older connection is never cached.
  let generation = 0;

  const drop = (): void => {
    generation += 1;
    connection = null;
    keyState = null;
  };

  const database = (): Promise<IDBDatabase> => {
    if (connection === null) {
      const opened = generation;
      connection = openVaultDb({
        idb: deps.idb,
        now,
        name: deps.name,
        migrations: deps.migrations,
        blockedTimeoutMs: deps.blockedTimeoutMs,
        onVersionChange: drop,
        onClose: drop,
      });
      // A failed open is not cached: the next operation tries again.
      connection.catch(() => {
        if (generation === opened) drop();
      });
    }
    return connection;
  };

  const keys = (): Promise<KeyState> => {
    if (keyState === null) {
      const loading = generation;
      keyState = database().then((db) => ensureKeys(db, deps.crypto, now));
      keyState.then(
        (state) => {
          // keys-lost is re-checked on every call, so a repaired vault is seen.
          if (state.status !== 'ready' && generation === loading) {
            keyState = null;
          }
        },
        () => {
          if (generation === loading) keyState = null;
        },
      );
    }
    return keyState;
  };

  /** The site backfill of this connection (schema version 3), run once. */
  let backfill: { generation: number; done: Promise<void> } | null = null;

  const context = async (): Promise<VaultContext> => {
    const state = await keys();
    if (state.status !== 'ready') throw new VaultError('keys-lost');
    const ready: VaultContext = {
      db: await database(),
      crypto: deps.crypto,
      keys: state.keys,
      now,
    };
    // Stored values get their site's stand-in before anything is masked.
    if (backfill?.generation !== generation) {
      const running = backfillSiteStandIns(ready).then(() => undefined);
      backfill = { generation, done: running };
      // A failure is reported to this operation and retried by the next.
      running.catch(() => {
        if (backfill?.done === running) backfill = null;
      });
    }
    await backfill.done;
    return ready;
  };

  const close = (): void => {
    const current = connection;
    drop();
    if (current !== null) {
      void current.then(
        (db) => {
          db.close();
        },
        // A connection that failed to open has nothing to close; the
        // failure was already reported to the operation that opened it.
        () => undefined,
      );
    }
  };

  return {
    ensureKeys: keys,
    createConversation: async (input) =>
      createConversation(await context(), input),
    findByReal: async (conversationId, real) =>
      findByReal(await context(), conversationId, real),
    isStandInTaken: async (conversationId, surrogate) =>
      isStandInTaken(await context(), conversationId, surrogate),
    insertMapping: async (input) => insertMapping(await context(), input),
    loadConversation: async (conversationId) =>
      loadConversation(await context(), conversationId),
    findForeignStandIns: async (site, conversationId, texts) =>
      findForeignStandIns(await context(), site, conversationId, texts),
    prepareMask: async (request) => prepareMask(await context(), request),
    peekMask: async (conversationId, items) =>
      peekMask(await context(), conversationId, items),
    commitMask: async (conversationId, entries, reused) =>
      commitMask(await context(), conversationId, entries, reused),
    migrate: async (from, to) => migrateConversation(await context(), from, to),
    listPolicies: async () => listPolicies(await context()),
    savePolicy: async (input) => savePolicy(await context(), input),
    removePolicy: async (id) => removePolicy(await context(), id),
    listConcepts: async () => listConcepts(await context()),
    saveConcept: async (input, id) => saveConcept(await context(), input, id),
    removeConcept: async (id) => removeConcept(await context(), id),
    addLog: async (entry) => addLog(await context(), entry),
    listLogs: async (filter) => listLogs(await context(), filter),
    clearLogs: async () => clearLogs(await context()),
    countLogs: async () => countLogs(await context()),
    revealLog: async (id) => revealLog(await context(), id),
    deleteExpired: async (options) =>
      deleteExpired(await database(), now(), options),
    deleteDatabase: async () => {
      // Transactions already running finish first; the deletion waits for
      // the connection to close.
      close();
      await deleteVaultDb({
        idb: deps.idb,
        name: deps.name,
        blockedTimeoutMs: deps.blockedTimeoutMs,
      });
    },
    close,
  };
}
