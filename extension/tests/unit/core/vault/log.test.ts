import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { deleteExpired } from '@/src/core/vault/cleanup.ts';
import {
  addLog,
  clearLogs,
  isLogEntry,
  listLogs,
  logCsv,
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
