/**
 * The privacy log (U13, F17; 05 §2.4): what PromptVeil did, by site, type,
 * time and count: masked, released by the user, blocked, restored,
 * cancelled. Rows hold types, counts, stand-ins (what the AI saw, not
 * secret) and the risk's level and category names; never a real value. A
 * row's real values are read only through `revealLog`, from the encrypted
 * mappings of its conversation, when the user asks on the options page.
 * Rows go with the auto-delete period (cleanup.ts).
 */
import { isEntityType, type EntityType } from '@/src/shared/entities.ts';
import { forEachCursor, requestResult, withTransaction } from './db.ts';
import { loadConversation, type VaultContext } from './mappings.ts';
import { INDEX, STORE } from './schema.ts';

export type LogAction =
  'masked' | 'released' | 'blocked' | 'restored' | 'cancelled';

export const LOG_ACTIONS: readonly LogAction[] = [
  'masked',
  'released',
  'blocked',
  'restored',
  'cancelled',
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

export async function addLog(
  context: VaultContext,
  entry: LogEntry,
): Promise<void> {
  await withTransaction(
    context.db,
    [STORE.log],
    'readwrite',
    async (transaction) => {
      await requestResult(transaction.objectStore(STORE.log).add(entry));
    },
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
