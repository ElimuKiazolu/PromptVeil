/**
 * After the version 3 upgrade: fills in the site hash of every mapping
 * stored before it and records each value's first stand-in for its site
 * (P8.4; the earliest mapping wins, owner decision 2a). Needs the keys (the
 * hash is over the decrypted normal form), so the service runs it once the
 * keys are ready and before any masking; a record that fails to decrypt is
 * left as it is (counted). Mappings and their stand-ins are not changed, so
 * restoring stays the same. Marked done in `meta` so it runs once.
 */
import { decryptReal } from './crypto.ts';
import { requestResult, withTransaction } from './db.ts';
import { VaultError } from './errors.ts';
import { mappingBinding, type VaultContext } from './mappings.ts';
import { isMappingRecord } from './records.ts';
import { STORE } from './schema.ts';
import {
  recordSiteStandIn,
  siteKeysOf,
  siteOf,
  type SiteKeys,
} from './site.ts';
import type { Mapping } from '@/src/shared/entities.ts';

const DONE_KEY = 'siteBackfill';

export interface BackfillResult {
  /** Mappings given their site hash now. */
  filled: number;
  /** Mappings that could not be read (malformed or not decryptable). */
  failed: number;
}

/** True once the backfill has run in this database. */
async function isDone(context: VaultContext): Promise<boolean> {
  const marker: unknown = await withTransaction(
    context.db,
    [STORE.meta],
    'readonly',
    (transaction) =>
      requestResult(transaction.objectStore(STORE.meta).get(DONE_KEY)),
  );
  return marker !== undefined;
}

export async function backfillSiteStandIns(
  context: VaultContext,
): Promise<BackfillResult> {
  if (await isDone(context)) return { filled: 0, failed: 0 };
  const records = await withTransaction(
    context.db,
    [STORE.mappings],
    'readonly',
    (transaction) =>
      requestResult<unknown[]>(
        transaction.objectStore(STORE.mappings).getAll(),
      ),
  );
  let failed = 0;
  const pending: { mapping: Mapping; keys: SiteKeys }[] = [];
  for (const record of records) {
    if (!isMappingRecord(record)) {
      failed += 1;
      continue;
    }
    const site = siteOf(record.conversationId);
    if (record.siteHash !== undefined || site === null) continue;
    let normalised: string;
    try {
      ({ normalised } = await decryptReal(
        context.crypto,
        context.keys.enc,
        record.realEnc,
        mappingBinding(record),
      ));
    } catch (error) {
      if (error instanceof VaultError && error.code === 'decrypt-failed') {
        failed += 1;
        continue;
      }
      throw error;
    }
    pending.push({
      mapping: record,
      keys: await siteKeysOf(
        context,
        site,
        { type: record.type, subtype: record.subtype, normalised },
        record.type === 'PERSON' ? record.variants : [],
      ),
    });
  }
  // The earliest stand-in of each value becomes the site's.
  pending.sort(
    (a, b) =>
      a.mapping.createdAt - b.mapping.createdAt ||
      (a.mapping.id < b.mapping.id ? -1 : 1),
  );
  const now = context.now();
  return withTransaction(
    context.db,
    [STORE.mappings, STORE.siteStandIns, STORE.meta],
    'readwrite',
    async (transaction) => {
      const mappings = transaction.objectStore(STORE.mappings);
      const sites = transaction.objectStore(STORE.siteStandIns);
      let filled = 0;
      for (const { mapping, keys } of pending) {
        const current: unknown = await requestResult(mappings.get(mapping.id));
        // Deleted or changed meanwhile: left to a later write.
        if (!isMappingRecord(current) || current.siteHash !== undefined) {
          continue;
        }
        const site = siteOf(current.conversationId);
        if (site === null) continue;
        await requestResult(mappings.put({ ...current, siteHash: keys.value }));
        await recordSiteStandIn(
          sites,
          {
            site,
            type: current.type,
            subtype: current.subtype,
            surrogate: current.surrogate,
            variants: current.variants,
            locale: current.locale,
            keys,
          },
          mapping.createdAt,
        );
        filled += 1;
      }
      await requestResult(
        transaction.objectStore(STORE.meta).put({ key: DONE_KEY, value: now }),
      );
      return { filled, failed };
    },
  );
}
