import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { deleteExpired } from '@/src/core/vault/cleanup.ts';
import {
  addLog,
  clearLogs,
  countLogs,
  isLogEntry,
  listLogs,
  logCsv,
  MAX_LOG_ROWS,
  revealLog,
  type LogEntry,
} from '@/src/core/vault/log.ts';
import { STORE } from '@/src/core/vault/schema.ts';
import {
  dumpAll,
  findPlaintext,
  maskValues,
  readyContext,
  realValue,
} from './harness.ts';

const DAY = 86_400_000;

// Fixture identity address (example.com is reserved for documentation).
const DANA = realValue({
  type: 'EMAIL',
  subtype: null,
  country: null,
  value: 'dana.whitfield@example.com',
});

function entry(fields: Partial<LogEntry> = {}): LogEntry {
  return {
    timestamp: 10 * DAY,
    site: 'chatgpt',
    conversationId: 'chatgpt:conv-log-1',
    action: 'masked',
    counts: { EMAIL: 1 },
    standIns: [],
    riskLevel: 'low',
    riskClues: [],
    profile: 'personal',
    ...fields,
  };
}

describe('privacy log', () => {
  it('stores rows without real values and lists them newest first', async () => {
    const context = await readyContext(new IDBFactory(), () => 5 * DAY);
    const { standIns } = await maskValues(context, {
      conversationId: 'chatgpt:conv-log-1',
      site: 'chatgpt',
      status: 'active',
      items: [DANA],
    });
    await addLog(context, entry({ standIns, timestamp: 1 * DAY }));
    await addLog(
      context,
      entry({
        action: 'blocked',
        standIns: [],
        timestamp: 2 * DAY,
        site: 'claude',
        conversationId: null,
      }),
    );
    const rows = await listLogs(context);
    expect(rows.map((row) => row.action)).toEqual(['blocked', 'masked']);
    expect(rows[1]?.standIns).toEqual(standIns);
    const dump = await dumpAll(context.db);
    expect(findPlaintext(dump, [DANA.value])).toEqual([]);
  });

  it('filters by site, action and time', async () => {
    const context = await readyContext();
    await addLog(context, entry({ timestamp: 1 }));
    await addLog(
      context,
      entry({ timestamp: 2, site: 'claude', conversationId: null }),
    );
    await addLog(context, entry({ timestamp: 3, action: 'restored' }));
    expect((await listLogs(context, { site: 'claude' })).length).toBe(1);
    expect((await listLogs(context, { action: 'restored' })).length).toBe(1);
    expect(
      (await listLogs(context, { from: 2, to: 3 })).map((r) => r.timestamp),
    ).toEqual([3, 2]);
  });

  it('shows the real values behind a row only through the vault', async () => {
    const context = await readyContext();
    const { standIns } = await maskValues(context, {
      conversationId: 'chatgpt:conv-log-1',
      site: 'chatgpt',
      status: 'active',
      items: [DANA],
    });
    await addLog(context, entry({ standIns }));
    const [row] = await listLogs(context);
    expect(await revealLog(context, row?.id ?? -1)).toEqual([
      { standIn: standIns[0], real: DANA.value },
    ]);
  });

  it('clears the log', async () => {
    const context = await readyContext();
    await addLog(context, entry());
    await clearLogs(context);
    expect(await listLogs(context)).toEqual([]);
  });

  it('follows the auto-delete period', async () => {
    const now = 100 * DAY;
    const context = await readyContext(new IDBFactory(), () => now);
    await addLog(context, entry({ timestamp: now - 31 * DAY }));
    await addLog(context, entry({ timestamp: now - 2 * DAY }));
    await deleteExpired(context.db, now, { retentionDays: 30 });
    expect((await listLogs(context)).length).toBe(1);
    expect((await dumpAll(context.db)).get(STORE.log)).toHaveLength(1);
  });

  it('exports CSV without real values', () => {
    const csv = logCsv([
      {
        ...entry({ standIns: ['kai.hale@example.net'], riskClues: ['AGE'] }),
        id: 1,
      },
    ]);
    expect(csv.split('\n')[0]).toBe(
      'time,site,action,types,count,stand-ins,risk,risk clues,profile',
    );
    expect(csv).toContain('EMAIL:1');
    expect(csv).toContain('kai.hale@example.net');
  });

  it('refuses malformed rows', () => {
    expect(isLogEntry(entry())).toBe(true);
    expect(isLogEntry({ ...entry(), action: 'peeked' })).toBe(false);
    expect(isLogEntry({ ...entry(), counts: { NOPE: 1 } })).toBe(false);
    expect(isLogEntry({ ...entry(), riskClues: ['a value with spaces'] })).toBe(
      false,
    );
  });
});

describe('privacy log size', () => {
  /** Noon of day `n` in device time (merges go by the device's day). */
  const noon = (n: number): number => new Date(2027, 0, n, 12).getTime();
  const restored = (fields: Partial<LogEntry> = {}): LogEntry =>
    entry({
      action: 'restored',
      riskLevel: null,
      counts: { EMAIL: 1 },
      standIns: ['robin.e@example.org'],
      timestamp: noon(5),
      ...fields,
    });

  it('merges restores into one row per chat, type and day', async () => {
    const context = await readyContext(new IDBFactory(), () => noon(5));
    await addLog(context, restored());
    await addLog(
      context,
      restored({
        timestamp: noon(5) + 60_000,
        standIns: ['robin.e@example.org', 'sam.k@example.org'],
      }),
    );
    // Another type, chat, day, profile or site: rows of their own.
    await addLog(
      context,
      restored({ counts: { PERSON: 1 }, standIns: ['Robin Example'] }),
    );
    await addLog(context, restored({ conversationId: 'chatgpt:conv-log-2' }));
    await addLog(context, restored({ timestamp: noon(6) }));
    await addLog(context, restored({ profile: 'work-acme' }));
    await addLog(
      context,
      restored({ site: 'claude', conversationId: 'claude:conv-log-1' }),
    );
    // Outside a known chat, and other actions: never merged.
    await addLog(context, restored({ conversationId: null }));
    await addLog(context, restored({ conversationId: null }));
    await addLog(context, entry({ timestamp: noon(5) }));
    await addLog(context, entry({ timestamp: noon(5) }));
    const rows = await listLogs(context);
    expect(rows).toHaveLength(10);
    const merged = rows.filter(
      (row) =>
        row.action === 'restored' &&
        row.conversationId === 'chatgpt:conv-log-1' &&
        row.profile === 'personal' &&
        row.counts.EMAIL !== undefined &&
        row.timestamp < noon(6),
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      counts: { EMAIL: 2 },
      standIns: ['robin.e@example.org', 'sam.k@example.org'],
      timestamp: noon(5) + 60_000,
    });
    expect(await countLogs(context)).toBe(10);
  });

  it('splits a restore of several types into one row per type', async () => {
    const context = await readyContext(new IDBFactory(), () => noon(5));
    await addLog(context, restored({ counts: { EMAIL: 2, PERSON: 1 } }));
    await addLog(
      context,
      restored({
        counts: { PERSON: 2 },
        standIns: ['Robin Example', 'Sam Keller'],
      }),
    );
    const rows = await listLogs(context);
    expect(
      rows
        .map((row) => row.counts)
        .sort(
          (a, b) =>
            Object.keys(a)[0]?.localeCompare(Object.keys(b)[0] ?? '') ?? 0,
        ),
    ).toEqual([{ EMAIL: 2 }, { PERSON: 3 }]);
  });

  it('counts distinct values, not how often a reply settles', async () => {
    const context = await readyContext(new IDBFactory(), () => noon(5));
    const names = (standIns: string[]): LogEntry =>
      restored({ counts: { PERSON: standIns.length }, standIns });
    // The same reply settling three times, then a reply with one new name
    // and one already restored (in another case).
    await addLog(context, names(['Amanda', 'Robin Example']));
    await addLog(context, names(['Amanda', 'Robin Example']));
    await addLog(context, names(['Amanda', 'Robin Example']));
    await addLog(context, names(['robin example', 'Sam Keller']));
    const rows = await listLogs(context);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      counts: { PERSON: 3 },
      standIns: ['Amanda', 'Robin Example', 'Sam Keller'],
    });
  });

  it('keeps at most MAX_LOG_ROWS rows, removing the oldest first', async () => {
    const context = await readyContext(new IDBFactory(), () => 5 * DAY);
    for (let i = 0; i < MAX_LOG_ROWS + 3; i += 1) {
      await addLog(context, entry({ timestamp: 1 * DAY + i }));
    }
    expect(await countLogs(context)).toBe(MAX_LOG_ROWS);
    const rows = await listLogs(context, {}, MAX_LOG_ROWS + 10);
    expect(rows.at(-1)?.timestamp).toBe(1 * DAY + 3);
    expect(rows[0]?.timestamp).toBe(1 * DAY + MAX_LOG_ROWS + 2);
  }, 120_000);
});
