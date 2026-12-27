import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import type { NewValuePolicy } from '@/src/core/policy/types.ts';
import { ensureKeys } from '@/src/core/vault/keys.ts';
import {
  listPolicies,
  removePolicy,
  savePolicy,
} from '@/src/core/vault/policies.ts';
import { STORE } from '@/src/core/vault/schema.ts';
import {
  clearRaw,
  dumpAll,
  findPlaintext,
  getRaw,
  putRaw,
  readyContext,
  webCrypto,
} from './harness.ts';

/** Fictional values. */
const EMAIL: NewValuePolicy = {
  list: 'never_mask',
  type: 'EMAIL',
  subtype: null,
  value: 'robin_hale@example.com',
  normalised: 'robin_hale@example.com',
  scope: 'everywhere',
  profile: null,
  standIn: null,
  match: 'word',
};

const NAME: NewValuePolicy = {
  list: 'always_mask',
  type: 'PERSON',
  subtype: null,
  value: 'Priya Venkataraman',
  normalised: 'priya venkataraman',
  scope: 'claude',
  profile: null,
  standIn: 'Dana Reed',
  match: 'word',
};

describe('the custom-terms store (per-value rules)', () => {
  it('stores rules encrypted and reads them back', async () => {
    const context = await readyContext();
    await savePolicy(context, EMAIL);
    await savePolicy(context, NAME);
    const { policies, failed } = await listPolicies(context);
    expect(failed).toBe(0);
    expect(
      policies
        .map((policy) => [
          policy.list,
          policy.value,
          policy.scope,
          policy.standIn,
        ])
        .sort(),
    ).toEqual(
      [
        ['always_mask', 'Priya Venkataraman', 'claude', 'Dana Reed'],
        ['never_mask', 'robin_hale@example.com', 'everywhere', null],
      ].sort(),
    );
    const dump = await dumpAll(context.db);
    const forms = [
      'robin_hale',
      'example.com',
      'Priya',
      'priya',
      'Venkataraman',
      'Dana Reed',
    ];
    expect(findPlaintext(dump.get(STORE.customTerms), forms)).toEqual([]);
  });

  it('replaces the rule for the same value and scope, keeps other scopes', async () => {
    const context = await readyContext();
    await savePolicy(context, NAME);
    await savePolicy(context, { ...NAME, standIn: 'Hazel Fisher' });
    await savePolicy(context, { ...NAME, scope: 'everywhere', standIn: null });
    const { policies } = await listPolicies(context);
    expect(
      policies.map((policy) => [policy.scope, policy.standIn]).sort(),
    ).toEqual([
      ['claude', 'Hazel Fisher'],
      ['everywhere', null],
    ]);
  });

  it('turns an always rule into a never rule for the same value', async () => {
    const context = await readyContext();
    await savePolicy(context, { ...EMAIL, list: 'always_mask' });
    await savePolicy(context, EMAIL);
    const { policies } = await listPolicies(context);
    expect(policies.map((policy) => policy.list)).toEqual(['never_mask']);
  });

  it('refuses a stand-in on a never rule', async () => {
    const context = await readyContext();
    await expect(
      savePolicy(context, { ...EMAIL, standIn: 'x@example.org' }),
    ).rejects.toMatchObject({ code: 'corrupt-record' });
  });

  it('removes a rule by id', async () => {
    const context = await readyContext();
    const id = await savePolicy(context, EMAIL);
    expect(await removePolicy(context, id)).toBe(true);
    expect(await removePolicy(context, id)).toBe(false);
    expect((await listPolicies(context)).policies).toEqual([]);
  });

  it('leaves out records that fail to decrypt or have another shape', async () => {
    const context = await readyContext();
    const id = await savePolicy(context, EMAIL);
    const record = (await getRaw(context.db, STORE.customTerms, id)) as Record<
      string,
      unknown
    >;
    // A ciphertext moved to another record does not decrypt there.
    await putRaw(context.db, STORE.customTerms, {
      ...record,
      id: 'moved',
      termHash: 'other',
    });
    await putRaw(context.db, STORE.customTerms, { id: 'junk' });
    const { policies, failed } = await listPolicies(context);
    expect(policies).toHaveLength(1);
    expect(failed).toBe(2);
  });

  it('counts as encrypted data for the keys-lost check', async () => {
    const factory = new IDBFactory();
    const context = await readyContext(factory);
    await savePolicy(context, EMAIL);
    await clearRaw(context.db, STORE.keys);
    const state = await ensureKeys(context.db, webCrypto, () => 2_000);
    expect(state.status).toBe('keys-lost');
  });
});
