import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { deleteExpired } from '@/src/core/vault/cleanup.ts';
import { openVaultDb, requestResult } from '@/src/core/vault/db.ts';
import { ensureKeys } from '@/src/core/vault/keys.ts';
import {
  createConversation,
  findForeignStandIns,
  insertMapping,
  loadConversation,
  type RealValue,
  type VaultContext,
} from '@/src/core/vault/mappings.ts';
import {
  commitMask,
  peekMask,
  prepareMask,
  type PreparedValue,
} from '@/src/core/vault/mask.ts';
import { MIGRATIONS, STORE } from '@/src/core/vault/schema.ts';
import { createVaultService } from '@/src/core/vault/service.ts';
import { backfillSiteStandIns } from '@/src/core/vault/site-backfill.ts';
import { isSiteStandIn, namePartPairs } from '@/src/core/vault/site.ts';
import {
  dumpAll,
  findPlaintext,
  needles,
  readyContext,
  realValue,
  webCrypto,
} from './harness.ts';

// Fictional people (fixture-style names) and a reserved-domain email.
const PRIYA = realValue({
  type: 'PERSON',
  subtype: null,
  country: null,
  value: 'Priya Venkataraman',
});
const PRIYA_SHAH = realValue({
  type: 'PERSON',
  subtype: null,
  country: null,
  value: 'Priya Shah',
});
const EMAIL = realValue({
  type: 'EMAIL',
  subtype: null,
  country: null,
  value: 'robin_hale@example.com',
});

const CLAUDE_A = 'claude:3d0c007c-0000-4000-8000-000000000001';
const CLAUDE_B = 'claude:3d0c007c-0000-4000-8000-000000000002';
const CHATGPT_A = 'chatgpt:6800a1b2-c3d4-4e5f-8a9b-0c1d2e3f4a5b';

const prepare = (
  context: VaultContext,
  conversationId: string,
  items: readonly RealValue[],
) =>
  prepareMask(context, {
    conversationId,
    site: conversationId.startsWith('claude') ? 'claude' : 'chatgpt',
    status: 'active',
    items,
  });

/** Stores `standIn` for `real` in the conversation (as a send would). */
async function store(
  context: VaultContext,
  conversationId: string,
  real: RealValue,
  standIn: string,
) {
  await prepare(context, conversationId, [real]);
  const parts = real.type === 'PERSON' ? standIn.split(' ') : [];
  return commitMask(context, conversationId, [
    {
      real,
      standIn,
      standInNormalised: standIn.toLowerCase(),
      variants: parts,
      locale: 'en_GB',
    },
  ]);
}

const offerOf = (value: PreparedValue | undefined) =>
  value?.kind === 'new' ? value.site : 'not new';

describe('consistent stand-ins per site (schema version 3)', () => {
  it('offers a value the stand-in its site gave it first, in another conversation', async () => {
    const context = await readyContext();
    await store(context, CLAUDE_A, PRIYA, 'Aliza Hunt');
    const prepared = await prepare(context, CLAUDE_B, [PRIYA, EMAIL]);
    expect(offerOf(prepared.values[0])).toEqual({
      standIn: 'Aliza Hunt',
      variants: ['Aliza', 'Hunt'],
      locale: 'en_GB',
    });
    // A value the site has not seen gets no offer.
    expect(offerOf(prepared.values[1])).toBeNull();
    // Peeking offers it too, without writing anything.
    const peeked = await peekMask(context, CLAUDE_B, [PRIYA]);
    expect(offerOf(peeked.values[0])).toMatchObject({ standIn: 'Aliza Hunt' });
  });

  it("never offers one site's stand-in on another site", async () => {
    const context = await readyContext();
    await store(context, CLAUDE_A, PRIYA, 'Aliza Hunt');
    const prepared = await prepare(context, CHATGPT_A, [PRIYA]);
    expect(offerOf(prepared.values[0])).toBeNull();
  });

  it("keeps the first stand-in as the site's when another conversation used its own", async () => {
    const context = await readyContext();
    await store(context, CLAUDE_A, PRIYA, 'Aliza Hunt');
    // The offer did not fit there, so that chat got another one.
    await store(context, CLAUDE_B, PRIYA, 'Mara Quinn');
    const third = 'claude:3d0c007c-0000-4000-8000-000000000003';
    const prepared = await prepare(context, third, [PRIYA]);
    expect(offerOf(prepared.values[0])).toMatchObject({
      standIn: 'Aliza Hunt',
    });
    // Each conversation restores its own.
    const loaded = await loadConversation(context, CLAUDE_B);
    expect(loaded.entries.map((entry) => entry.surrogate)).toEqual([
      'Mara Quinn',
    ]);
  });

  it('records name parts, and marks a part two people share ambiguous', async () => {
    const context = await readyContext();
    await store(context, CLAUDE_A, PRIYA, 'Aliza Hunt');
    const given = realValue({
      type: 'PERSON',
      subtype: null,
      country: null,
      value: 'Priya',
    });
    expect(
      offerOf((await prepare(context, CLAUDE_B, [given])).values[0]),
    ).toMatchObject({ standIn: 'Aliza' });
    // Another Priya with another stand-in given name: "Priya" alone is no
    // longer one person's.
    await store(context, CLAUDE_B, PRIYA_SHAH, 'Nell Ford');
    const third = 'claude:3d0c007c-0000-4000-8000-000000000003';
    expect(
      offerOf((await prepare(context, third, [given])).values[0]),
    ).toBeNull();
    const family = realValue({
      type: 'PERSON',
      subtype: null,
      country: null,
      value: 'Venkataraman',
    });
    expect(
      offerOf((await prepare(context, third, [family])).values[0]),
    ).toMatchObject({ standIn: 'Hunt' });
  });

  it('pairs name parts only when both sides have the same number (two or more)', () => {
    expect(namePartPairs(PRIYA, ['Aliza', 'Hunt'])).toEqual([
      ['priya', 'Aliza'],
      ['venkataraman', 'Hunt'],
    ]);
    expect(namePartPairs(PRIYA, ['Aliza'])).toEqual([]);
    expect(namePartPairs(EMAIL, ['a', 'b'])).toEqual([]);
  });

  it('stores no real value or normal form in the site records', async () => {
    const context = await readyContext();
    await store(context, CLAUDE_A, PRIYA, 'Aliza Hunt');
    await store(context, CLAUDE_A, EMAIL, 'kai.brennan@example.net');
    const dump = await dumpAll(context.db);
    const records = dump.get(STORE.siteStandIns) ?? [];
    expect(records.length).toBeGreaterThan(2);
    expect(records.every(isSiteStandIn)).toBe(true);
    expect(
      findPlaintext(records, [...needles(PRIYA), ...needles(EMAIL)]),
    ).toEqual([]);
  });

  it('drops a site record with the last conversation that used it', async () => {
    let clock = 1_000;
    const context = await readyContext(new IDBFactory(), () => clock);
    await store(context, CLAUDE_A, PRIYA, 'Aliza Hunt');
    clock = 1_000 + 400 * 86_400_000;
    await store(context, CLAUDE_B, EMAIL, 'kai.brennan@example.net');
    const result = await deleteExpired(context.db, clock, {
      retentionDays: 30,
    });
    expect(result.conversations).toEqual([CLAUDE_A]);
    const records = (await dumpAll(context.db)).get(STORE.siteStandIns) ?? [];
    expect(
      records.filter(isSiteStandIn).map((record) => record.surrogate),
    ).toEqual(['kai.brennan@example.net']);
  });
});

describe('the version 3 backfill', () => {
  it("upgrades version 2 data: every mapping kept and hashed, the earliest stand-in the site's", async () => {
    const factory = new IDBFactory();
    // Version 2, with mappings stored as before (no site hash).
    const v2 = await openVaultDb({
      idb: factory,
      now: () => 1,
      migrations: MIGRATIONS.slice(0, 2),
    });
    const keys = await ensureKeys(v2, webCrypto, () => 1);
    if (keys.status !== 'ready') throw new Error('keys not ready');
    let clock = 100;
    const old: VaultContext = {
      db: v2,
      crypto: webCrypto,
      keys: keys.keys,
      now: () => (clock += 1),
    };
    for (const id of [CLAUDE_A, CLAUDE_B]) {
      await createConversation(old, { id, site: 'claude', status: 'active' });
    }
    const mapping = (conversationId: string, surrogate: string) => ({
      conversationId,
      real: PRIYA,
      surrogate,
      variants: surrogate.split(' '),
      locale: 'en_GB',
      parentId: null,
      source: 'ner' as const,
      confidence: 0.9,
    });
    await insertMapping(old, mapping(CLAUDE_A, 'Aliza Hunt'));
    await insertMapping(old, mapping(CLAUDE_B, 'Mara Quinn'));
    v2.close();

    const vault = createVaultService({ idb: factory, crypto: webCrypto });
    const loaded = await vault.loadConversation(CLAUDE_B);
    // Restoring is unchanged.
    expect(loaded.entries.map((entry) => entry.surrogate)).toEqual([
      'Mara Quinn',
    ]);
    const third = 'claude:3d0c007c-0000-4000-8000-000000000003';
    const prepared = await vault.prepareMask({
      conversationId: third,
      site: 'claude',
      status: 'active',
      items: [PRIYA],
    });
    expect(offerOf(prepared.values[0])).toMatchObject({
      standIn: 'Aliza Hunt',
    });
    vault.close();

    const db = await openVaultDb({ idb: factory, now: () => 2 });
    expect(db.version).toBe(MIGRATIONS.length);
    const mappings = (await dumpAll(db)).get(STORE.mappings) ?? [];
    expect(mappings).toHaveLength(2);
    expect(
      mappings.every(
        (record) =>
          typeof (record as { siteHash?: unknown }).siteHash === 'string',
      ),
    ).toBe(true);
    const marker: unknown = await requestResult(
      db.transaction(STORE.meta).objectStore(STORE.meta).get('siteBackfill'),
    );
    expect(marker).toBeDefined();
    db.close();
  });

  it('runs once, and leaves undecryptable records out', async () => {
    const context = await readyContext();
    await createConversation(context, {
      id: CLAUDE_A,
      site: 'claude',
      status: 'active',
    });
    await insertMapping(context, {
      conversationId: CLAUDE_A,
      real: EMAIL,
      surrogate: 'kai.brennan@example.net',
      variants: [],
      locale: null,
      parentId: null,
      source: 'rule',
      confidence: 1,
    });
    expect(await backfillSiteStandIns(context)).toEqual({
      filled: 1,
      failed: 0,
    });
    expect(await backfillSiteStandIns(context)).toEqual({
      filled: 0,
      failed: 0,
    });
  });
});

describe('name parts by stand-in (schema version 4)', () => {
  it('finds a stand-in first name by its site record and gives the real part', async () => {
    const context = await readyContext();
    await store(context, CLAUDE_A, PRIYA, 'Aliza Hunt');
    const found = await findForeignStandIns(context, 'claude', CLAUDE_B, [
      'Aliza',
      'Hunt',
      'Aliza Hunt',
    ]);
    expect(found.results).toEqual([
      expect.objectContaining({
        status: 'match',
        type: 'PERSON',
        surrogate: 'Aliza',
        real: 'Priya',
        part: true,
      }),
      expect.objectContaining({
        status: 'match',
        surrogate: 'Hunt',
        real: 'Venkataraman',
        part: true,
      }),
      expect.objectContaining({
        status: 'match',
        surrogate: 'Aliza Hunt',
        real: 'Priya Venkataraman',
        part: false,
      }),
    ]);
  });

  it('never resolves a part on another site, or an ambiguous part', async () => {
    const context = await readyContext();
    await store(context, CLAUDE_A, PRIYA, 'Aliza Hunt');
    const elsewhere = await findForeignStandIns(context, 'chatgpt', CHATGPT_A, [
      'Aliza',
    ]);
    expect(elsewhere.results).toEqual([{ status: 'none' }]);
    // "priya" now stands for two stand-in parts: ambiguous for good (its
    // record keeps the first stand-in part; the second was never recorded).
    await store(context, CLAUDE_B, PRIYA_SHAH, 'Mona Reyes');
    const found = await findForeignStandIns(context, 'claude', CLAUDE_B, [
      'Aliza',
      'Mona',
      'Reyes',
    ]);
    expect(found.results).toEqual([
      { status: 'ambiguous' },
      { status: 'none' },
      expect.objectContaining({ status: 'match', real: 'Shah', part: true }),
    ]);
  });

  it('looks only at single capitalised words, and finds nothing unknown', async () => {
    const context = await readyContext();
    await store(context, CLAUDE_A, PRIYA, 'Aliza Hunt');
    const found = await findForeignStandIns(context, 'claude', CLAUDE_B, [
      'aliza',
      'Zebedee',
    ]);
    expect(found.results).toEqual([{ status: 'none' }, { status: 'none' }]);
  });

  it('upgrades a version 3 database with its records to version 4', async () => {
    const factory = new IDBFactory();
    const v3 = await openVaultDb({
      idb: factory,
      now: () => 1,
      migrations: MIGRATIONS.slice(0, 3),
    });
    expect(v3.version).toBe(3);
    v3.close();
    const db = await openVaultDb({ idb: factory, now: () => 2 });
    expect(db.version).toBe(4);
    const tx = db.transaction(STORE.siteStandIns, 'readonly');
    expect([...tx.objectStore(STORE.siteStandIns).indexNames]).toContain(
      'by_surrogate',
    );
    db.close();
  });
});
