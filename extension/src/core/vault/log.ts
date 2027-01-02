/**
 * The privacy log (U13, F17; 05 §2.4): what PromptVeil did, by site, type,
 * time and count: masked, released by the user, blocked, restored,
 * cancelled, files uploaded after their warning. Rows hold types, counts, stand-ins (what the AI saw, not
 * secret) and the risk's level and category names; never a real value. A
 * row's real values are read only through `revealLog`, from the encrypted
 * mappings of its conversation, when the user asks on the options page.
 * Rows go with the auto-delete period (cleanup.ts).
 */
import { isEntityType, type EntityType } from '@/src/shared/entities.ts';
import { forEachCursor, requestResult, withTransaction } from './db.ts';
import { loadConversation, type VaultContext } from './mappings.ts';
import { INDEX, STORE } from './schema.ts';

/**
 * 'uploaded': a file the user let go after its warning (upload guard,
 * 1.0.2): the types found in it, counted; never its name or content.
 */
export type LogAction =
  'masked' | 'released' | 'blocked' | 'restored' | 'cancelled' | 'uploaded';

export const LOG_ACTIONS: readonly LogAction[] = [
  'masked',
  'released',
  'blocked',
  'restored',
  'cancelled',
  'uploaded',
];

/** A row as written (05 §2.4 fields plus stand-ins). */
export interface LogEntry {
  timestamp: number;
  site: string;
  conversationId: string | null;
  action: LogAction;
  counts: Partial<Record<EntityType, number>>;
  /** The stand-ins the AI saw (at most 50). */
  standIns: string[];
  riskLevel: 'low' | 'medium' | 'high' | null;
  /** Category names only, e.g. ['AGE', 'TOWN']. */
  riskClues: string[];
  /** The work profile in use (FB-1.3). */
  profile: string;
}

export interface LogRow extends LogEntry {
  id: number;
}

export const MAX_LOG_STAND_INS = 50;

export function isLogEntry(value: unknown): value is LogEntry {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  const counts = r.counts;
  return (
    typeof r.timestamp === 'number' &&
    typeof r.site === 'string' &&
    (r.conversationId === null || typeof r.conversationId === 'string') &&
    (LOG_ACTIONS as readonly unknown[]).includes(r.action) &&
    typeof counts === 'object' &&
    counts !== null &&
    Object.entries(counts).every(
      ([type, n]) =>
        isEntityType(type) &&
        typeof n === 'number' &&
        Number.isSafeInteger(n) &&
        n >= 0,
    ) &&
    Array.isArray(r.standIns) &&
    r.standIns.length <= MAX_LOG_STAND_INS &&
    r.standIns.every((s) => typeof s === 'string' && s.length <= 4096) &&
    (r.riskLevel === null ||
      r.riskLevel === 'low' ||
      r.riskLevel === 'medium' ||
      r.riskLevel === 'high') &&
    Array.isArray(r.riskClues) &&
    r.riskClues.every(
      (c) => typeof c === 'string' && /^[A-Z]{2,12}$/u.test(c),
    ) &&
    typeof r.profile === 'string'
  );
}

/** The log keeps at most this many rows; the oldest go first. */
export const MAX_LOG_ROWS = 5_000;

/** Midnight (device time) of the day `timestamp` falls on. */
function dayStart(timestamp: number): number {
  const day = new Date(timestamp);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
}

/** The one type of a row's counts, or null when it holds several or none. */
function onlyType(counts: LogEntry['counts']): EntityType | null {
  const types = Object.keys(counts).filter(isEntityType);
  return types.length === 1 ? (types[0] ?? null) : null;
}

/**
 * Adds a row. "Restored" rows are merged: one per chat, type and day
 * (device time), counting the distinct values of that type restored in the
 * chat that day (an entry of one type names them by its stand-ins; the
 * same value restored again adds nothing), with its stand-ins (at most 50)
 * and the latest time. A restore outside a
 * known chat is a row of its own. Past MAX_LOG_ROWS the oldest rows are
 * removed, in the same transaction.
 */
export async function addLog(
  context: VaultContext,
  entry: LogEntry,
): Promise<void> {
  await withTransaction(
    context.db,
    [STORE.log],
    'readwrite',
    async (transaction) => {
      const store = transaction.objectStore(STORE.log);
      if (entry.action === 'restored' && entry.conversationId !== null) {
        const byType = Object.entries(entry.counts).filter(
          (pair): pair is [EntityType, number] =>
            isEntityType(pair[0]) && typeof pair[1] === 'number',
        );
        // Stand-ins name their values only for an entry of one type.
        const distinct = byType.length === 1;
        for (const [type, count] of byType) {
          await mergeRestored(store, entry, type, count, distinct);
        }
      } else {
        await requestResult(store.add(entry));
      }
      await trimLog(store);
    },
  );
}

/** Adds one type of a restore to that chat's row of the day, or a new row. */
async function mergeRestored(
  store: IDBObjectStore,
  entry: LogEntry,
  type: EntityType,
  count: number,
  distinct: boolean,
): Promise<void> {
  // Set inside the cursor walk.
  const found = { merged: false };
  const day = dayStart(entry.timestamp);
  // Newest first: today's rows are at the end, so the walk is short.
  await forEachCursor(
    store.index(INDEX.logByTimestamp).openCursor(null, 'prev'),
    (cursor) => {
      const row: unknown = cursor.value;
      if (isLogEntry(row) && row.timestamp < day) return false;
      if (
        !isLogEntry(row) ||
        row.action !== 'restored' ||
        row.site !== entry.site ||
        row.conversationId !== entry.conversationId ||
        row.profile !== entry.profile ||
        dayStart(row.timestamp) !== day ||
        onlyType(row.counts) !== type
      ) {
        return true;
      }
      // The row counts distinct values: a stand-in it already holds (the
      // same reply settling again, the value shown again) adds nothing.
      // Once its list is full, a value not on it counts as new.
      const standIns = [...row.standIns];
      const held = new Set(standIns.map((s) => s.toLowerCase()));
      let added = distinct && entry.standIns.length > 0 ? 0 : count;
      for (const standIn of entry.standIns) {
        const key = standIn.toLowerCase();
        if (held.has(key)) continue;
        held.add(key);
        if (distinct) added += 1;
        if (standIns.length < MAX_LOG_STAND_INS) standIns.push(standIn);
      }
      cursor.update({
        ...row,
        timestamp: Math.max(row.timestamp, entry.timestamp),
        counts: { [type]: (row.counts[type] ?? 0) + added },
        standIns,
      } satisfies LogEntry);
      found.merged = true;
      return false;
    },
  );
  if (!found.merged) {
    await requestResult(store.add({ ...entry, counts: { [type]: count } }));
  }
}

/** Removes the oldest rows past MAX_LOG_ROWS. */
async function trimLog(store: IDBObjectStore): Promise<void> {
  let extra = (await requestResult(store.count())) - MAX_LOG_ROWS;
  if (extra <= 0) return;
  await forEachCursor(
    store.index(INDEX.logByTimestamp).openCursor(),
    (cursor) => {
      cursor.delete();
      extra -= 1;
      return extra > 0;
    },
  );
}

/** How many rows the log holds. */
export async function countLogs(context: VaultContext): Promise<number> {
  return withTransaction(context.db, [STORE.log], 'readonly', (transaction) =>
    requestResult(transaction.objectStore(STORE.log).count()),
  );
}

export interface LogFilter {
  readonly site?: string;
  readonly action?: LogAction;
  /** Epoch ms bounds, inclusive. */
  readonly from?: number;
  readonly to?: number;
}

/** Rows newest first (at most `limit`), filtered. */
export async function listLogs(
  context: VaultContext,
  filter: LogFilter = {},
  limit = 1_000,
): Promise<LogRow[]> {
  const rows: LogRow[] = [];
  await withTransaction(
    context.db,
    [STORE.log],
    'readonly',
    async (transaction) => {
      await forEachCursor(
        transaction
          .objectStore(STORE.log)
          .index(INDEX.logByTimestamp)
          .openCursor(null, 'prev'),
        (cursor) => {
          const value: unknown = cursor.value;
          if (
            isLogEntry(value) &&
            typeof cursor.primaryKey === 'number' &&
            (filter.site === undefined || value.site === filter.site) &&
            (filter.action === undefined || value.action === filter.action) &&
            (filter.from === undefined || value.timestamp >= filter.from) &&
            (filter.to === undefined || value.timestamp <= filter.to)
          ) {
            rows.push({ ...value, id: cursor.primaryKey });
          }
          return rows.length < limit;
        },
      );
    },
  );
  return rows;
}

export async function clearLogs(context: VaultContext): Promise<void> {
  await withTransaction(
    context.db,
    [STORE.log],
    'readwrite',
    async (transaction) => {
      await requestResult(transaction.objectStore(STORE.log).clear());
    },
  );
}

/**
 * The real values behind a row's stand-ins, decrypted from its
 * conversation's mappings (stand-ins the vault no longer holds are left
 * out). For the options page's explicit "show" only.
 */
export async function revealLog(
  context: VaultContext,
  id: number,
): Promise<{ standIn: string; real: string }[]> {
  const row = await withTransaction(
    context.db,
    [STORE.log],
    'readonly',
    async (transaction) =>
      requestResult<unknown>(transaction.objectStore(STORE.log).get(id)),
  );
  if (!isLogEntry(row) || row.conversationId === null) return [];
  const loaded = await loadConversation(context, row.conversationId);
  const wanted = new Set(row.standIns.map((s) => s.toLowerCase()));
  return loaded.entries
    .filter((entry) => wanted.has(entry.surrogate.toLowerCase()))
    .map((entry) => ({ standIn: entry.surrogate, real: entry.real }));
}

/** Rows to CSV (no real values: the rows hold none). */
export function logCsv(rows: readonly LogRow[]): string {
  const cell = (value: string): string =>
    /[",\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  const lines = [
    'time,site,action,types,count,stand-ins,risk,risk clues,profile',
  ];
  for (const row of rows) {
    const types = Object.entries(row.counts)
      .map(([type, n]) => `${type}:${String(n)}`)
      .join(' ');
    const count = Object.values(row.counts).reduce((a, b) => a + b, 0);
    lines.push(
      [
        new Date(row.timestamp).toISOString(),
        row.site,
        row.action,
        types,
        String(count),
        row.standIns.join(' '),
        row.riskLevel ?? '',
        row.riskClues.join(' '),
        row.profile,
      ]
        .map(cell)
        .join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}
