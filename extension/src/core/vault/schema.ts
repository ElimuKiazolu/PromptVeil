/**
 * IndexedDB schema of the `promptveil` database. MIGRATIONS[i] upgrades
 * version i to version i + 1 inside the upgrade transaction, so a failed step
 * rolls the whole upgrade back. Later versions append a step; a step never
 * drops user mappings without moving them.
 */

export const DB_NAME = 'promptveil';

export const STORE = {
  keys: 'keys',
  conversations: 'conversations',
  mappings: 'mappings',
  log: 'log',
  customTerms: 'customTerms',
  meta: 'meta',
  /** Version 3: each real value's stand-in for its site (P8.4). */
  siteStandIns: 'siteStandIns',
} as const;

export type StoreName = (typeof STORE)[keyof typeof STORE];

export const INDEX = {
  conversationsBySite: 'by_site',
  conversationsByLastUsedAt: 'by_lastUsedAt',
  mappingsByConversation: 'by_conversation',
  mappingsByConvRealHash: 'by_conv_realHash',
  mappingsByConvSurrogate: 'by_conv_surrogate',
  /** Version 2: stand-ins across conversations (cross-chat restoring). */
  mappingsBySurrogate: 'by_surrogate',
  /** Version 3: a real value's mappings across the site's conversations. */
  mappingsBySiteHash: 'by_siteHash',
  /** Version 4: site records by stand-in text (name parts in titles). */
  siteStandInsBySurrogate: 'by_surrogate',
  logByTimestamp: 'by_timestamp',
  logBySite: 'by_site',
  customTermsByList: 'by_list',
  customTermsByTermHash: 'by_termHash',
} as const;

export interface MigrationContext {
  db: IDBDatabase;
  transaction: IDBTransaction;
  now: number;
}

export type Migration = (context: MigrationContext) => void;

/** Records the version a migration step reached (call at the end of each step). */
export function setSchemaVersion(
  transaction: IDBTransaction,
  version: number,
): void {
  transaction
    .objectStore(STORE.meta)
    .put({ key: 'schemaVersion', value: version });
}

/** Version 1: every store and index of the schema. */
function createVersion1({ db, transaction, now }: MigrationContext): void {
  db.createObjectStore(STORE.keys, { keyPath: 'id' });

  const conversations = db.createObjectStore(STORE.conversations, {
    keyPath: 'id',
  });
  conversations.createIndex(INDEX.conversationsBySite, 'site');
  conversations.createIndex(INDEX.conversationsByLastUsedAt, 'lastUsedAt');

  const mappings = db.createObjectStore(STORE.mappings, { keyPath: 'id' });
  mappings.createIndex(INDEX.mappingsByConversation, 'conversationId');
  mappings.createIndex(
    INDEX.mappingsByConvRealHash,
    ['conversationId', 'realHash'],
    { unique: true },
  );
  mappings.createIndex(
    INDEX.mappingsByConvSurrogate,
    ['conversationId', 'surrogateNorm'],
    { unique: true },
  );

  const log = db.createObjectStore(STORE.log, {
    keyPath: 'id',
    autoIncrement: true,
  });
  log.createIndex(INDEX.logByTimestamp, 'timestamp');
  log.createIndex(INDEX.logBySite, 'site');

  const customTerms = db.createObjectStore(STORE.customTerms, {
    keyPath: 'id',
  });
  customTerms.createIndex(INDEX.customTermsByList, 'list');
  customTerms.createIndex(INDEX.customTermsByTermHash, 'termHash', {
    unique: true,
  });

  db.createObjectStore(STORE.meta, { keyPath: 'key' });
  setSchemaVersion(transaction, 1);
  transaction.objectStore(STORE.meta).put({ key: 'installedAt', value: now });
}

/**
 * Version 2 (P8.3 fix, owner-approved): an index on the stand-in's normal
 * form across conversations, so a stand-in the AI repeats in another chat
 * (e.g. from its memory) can be restored there. Stand-ins are stored as
 * the site received them (not secret); the index adds no data, and the
 * browser builds it from the existing records inside this step.
 */
function createVersion2({ transaction }: MigrationContext): void {
  transaction
    .objectStore(STORE.mappings)
    .createIndex(INDEX.mappingsBySurrogate, 'surrogateNorm');
  setSchemaVersion(transaction, 2);
}

/**
 * Version 3 (P8.4, owner-approved: consistent stand-ins per site): a store
 * of each real value's stand-in for its site (and of single name parts),
 * keyed by HMAC(lookup, site, type, subtype, normal form), and an index of
 * mappings by that key. Existing mappings are not changed here: the keyed
 * hash needs the decrypted normal form, so the service fills it in after
 * the upgrade (backfillSiteStandIns), when the keys are ready.
 */
function createVersion3({ db, transaction }: MigrationContext): void {
  db.createObjectStore(STORE.siteStandIns, { keyPath: 'siteHash' });
  transaction
    .objectStore(STORE.mappings)
    .createIndex(INDEX.mappingsBySiteHash, 'siteHash');
  setSchemaVersion(transaction, 3);
}

/**
 * Version 4 (P8.4 part B, owner decision 1a): an index of site records by
 * their stand-in text, so a single name part the site generated into a
 * chat title ("Recalling details about Kai") is found by its stand-in part
 * and restored while that part's record is active (one person on the
 * site). Records hold stand-in text only; the index adds no data.
 */
function createVersion4({ transaction }: MigrationContext): void {
  transaction
    .objectStore(STORE.siteStandIns)
    .createIndex(INDEX.siteStandInsBySurrogate, 'surrogate');
  setSchemaVersion(transaction, 4);
}

export const MIGRATIONS: readonly Migration[] = [
  createVersion1,
  createVersion2,
  createVersion3,
  createVersion4,
];
