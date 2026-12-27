/**
 * Auto-delete: conversations unused for longer than the retention period
 * are deleted with their mappings, and privacy-log rows older than the same
 * period (none when the period is "never"). Needs no keys, so it also runs when they are lost.
 * A site's stand-in for a value (site.ts) goes when no mapping of the value
 * is left, a name part when none of its persons and no value of its own is.
 */
import { forEachCursor, requestResult, withTransaction } from './db.ts';
import { isMappingRecord } from './records.ts';
import { INDEX, STORE } from './schema.ts';
import { isSiteStandIn } from './site.ts';

const DAY_MS = 86_400_000;

export interface CleanupOptions {
  /** Days a conversation may stay unused; 0 keeps conversations forever. */
  retentionDays: number;
}

export interface CleanupResult {
  /** IDs of the deleted conversations. */
  conversations: string[];
  mappings: number;
  logRows: number;
}

/** Deletes expired conversations, their mappings and old log rows in one transaction. */
export async function deleteExpired(
  db: IDBDatabase,
  now: number,
  options: CleanupOptions,
): Promise<CleanupResult> {
  return withTransaction(
    db,
    [
      STORE.conversations,
      STORE.mappings,
      STORE.log,
      STORE.meta,
      STORE.siteStandIns,
    ],
    'readwrite',
    async (transaction) => {
      const conversations: string[] = [];
      const expired: IDBValidKey[] = [];
      if (options.retentionDays > 0) {
        const cutoff = now - options.retentionDays * DAY_MS;
        // Ascending by lastUsedAt: stop at the first one still in use.
        await forEachCursor(
          transaction
            .objectStore(STORE.conversations)
            .index(INDEX.conversationsByLastUsedAt)
            .openCursor(),
          (cursor) => {
            if (typeof cursor.key !== 'number' || cursor.key >= cutoff) {
              return false;
            }
            expired.push(cursor.primaryKey);
            // Conversation IDs are strings; other keys are corrupt records.
            if (typeof cursor.primaryKey === 'string') {
              conversations.push(cursor.primaryKey);
            }
            cursor.delete();
            return true;
          },
        );
      }

      let mappings = 0;
      const mappingStore = transaction.objectStore(STORE.mappings);
      const siteHashes = new Set<string>();
      for (const id of expired) {
        const records = await requestResult<unknown[]>(
          mappingStore.index(INDEX.mappingsByConversation).getAll(id),
        );
        const keys = await requestResult(
          mappingStore.index(INDEX.mappingsByConversation).getAllKeys(id),
        );
        for (const record of records) {
          if (isMappingRecord(record) && record.siteHash !== undefined) {
            siteHashes.add(record.siteHash);
          }
        }
        for (const key of keys) {
          await requestResult(mappingStore.delete(key));
        }
        mappings += keys.length;
      }
      if (siteHashes.size > 0) {
        await dropUnusedSiteStandIns(transaction, siteHashes);
      }

      let logRows = 0;
      // The privacy log follows the auto-delete period (P10.2); kept with
      // the data when that is "never".
      const logCutoff =
        options.retentionDays > 0
          ? now - options.retentionDays * DAY_MS
          : Number.NEGATIVE_INFINITY;
      await forEachCursor(
        transaction
          .objectStore(STORE.log)
          .index(INDEX.logByTimestamp)
          .openCursor(),
        (cursor) => {
          if (typeof cursor.key !== 'number' || cursor.key >= logCutoff) {
            return false;
          }
          cursor.delete();
          logRows += 1;
          return true;
        },
      );

      await requestResult(
        transaction
          .objectStore(STORE.meta)
          .put({ key: 'lastCleanupAt', value: now }),
      );
      return { conversations, mappings, logRows };
    },
  );
}

/**
 * Deletes the site records of values none of whose mappings is left, and the
 * name parts whose persons are all gone (inside the cleanup transaction).
 */
async function dropUnusedSiteStandIns(
  transaction: IDBTransaction,
  removed: ReadonlySet<string>,
): Promise<void> {
  const bySiteHash = transaction
    .objectStore(STORE.mappings)
    .index(INDEX.mappingsBySiteHash);
  const sites = transaction.objectStore(STORE.siteStandIns);
  const unused = async (hash: string): Promise<boolean> =>
    (await requestResult(bySiteHash.count(hash))) === 0;
  for (const hash of removed) {
    if (await unused(hash)) await requestResult(sites.delete(hash));
  }
  const records = await requestResult<unknown[]>(sites.getAll());
  for (const record of records) {
    if (
      !isSiteStandIn(record) ||
      record.kind !== 'part' ||
      !record.personHashes.some((hash) => removed.has(hash))
    ) {
      continue;
    }
    let used = !(await unused(record.siteHash));
    for (const person of record.personHashes) {
      if (used) break;
      used = !(await unused(person));
    }
    if (!used) await requestResult(sites.delete(record.siteHash));
  }
}
