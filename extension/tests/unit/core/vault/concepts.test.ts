import { describe, expect, it } from 'vitest';
import type { NewConcept } from '@/src/core/concepts/types.ts';
import {
  listConcepts,
  removeConcept,
  saveConcept,
} from '@/src/core/vault/concepts.ts';
import {
  listPolicies,
  removePolicy,
  savePolicy,
} from '@/src/core/vault/policies.ts';
import { STORE } from '@/src/core/vault/schema.ts';
import {
  dumpAll,
  findPlaintext,
  getRaw,
  putRaw,
  readyContext,
} from './harness.ts';

/** A fictional concept. */
const FALCON: NewConcept = {
  label: 'Project Falcon',
  description: 'Our planned acquisition of a competitor.',
  keywords: ['Falcon deal', 'takeover'],
  examples: ['The board wants the acquisition signed by March.'],
  action: 'mask',
  standIn: '[a private Project Falcon matter]',
  profile: 'work',
};

describe('concepts in the vault (FB-1.4)', () => {
  it('stores every part encrypted and reads it back', async () => {
    const context = await readyContext();
    const id = await saveConcept(context, FALCON);
    const { concepts, failed } = await listConcepts(context);
    expect(failed).toBe(0);
    expect(concepts).toEqual([
      { ...FALCON, id, createdAt: expect.any(Number) as number },
    ]);
    const dump = await dumpAll(context.db);
    expect(
      findPlaintext(dump.get(STORE.customTerms), [
        'Falcon',
        'falcon',
        'acquisition',
        'takeover',
        'board',
        'private',
      ]),
    ).toEqual([]);
  });

  it('changes a concept in place, keeping its id and time', async () => {
    const context = await readyContext();
    const id = await saveConcept(context, FALCON);
    const before = (await listConcepts(context)).concepts[0];
    const again = await saveConcept(
      context,
      { ...FALCON, action: 'block', keywords: [] },
      id,
    );
    expect(again).toBe(id);
    const { concepts } = await listConcepts(context);
    expect(concepts).toHaveLength(1);
    expect(concepts[0]).toMatchObject({
      id,
      action: 'block',
      keywords: [],
      createdAt: before?.createdAt,
    });
  });

  it('refuses to change a concept that does not exist', async () => {
    const context = await readyContext();
    await expect(
      saveConcept(context, FALCON, '0b0b0b0b-0000-4000-8000-000000000000'),
    ).rejects.toMatchObject({ code: 'corrupt-record' });
  });

  it('removes a concept by id', async () => {
    const context = await readyContext();
    const id = await saveConcept(context, FALCON);
    expect(await removeConcept(context, id)).toBe(true);
    expect(await removeConcept(context, id)).toBe(false);
    expect((await listConcepts(context)).concepts).toEqual([]);
  });

  it('shares the store with value rules without mixing them', async () => {
    const context = await readyContext();
    const conceptId = await saveConcept(context, FALCON);
    const ruleId = await savePolicy(context, {
      list: 'always_mask',
      type: 'CUSTOM',
      subtype: null,
      value: 'Kestrel',
      normalised: 'Kestrel',
      scope: 'everywhere',
      profile: null,
      standIn: null,
      match: 'word',
    });
    const rules = await listPolicies(context);
    expect(rules.failed).toBe(0);
    expect(rules.policies.map((rule) => rule.id)).toEqual([ruleId]);
    expect((await listConcepts(context)).concepts.map((c) => c.id)).toEqual([
      conceptId,
    ]);
    // A rule's removal never takes a concept with it, and the other way round.
    expect(await removeConcept(context, ruleId)).toBe(false);
    expect(await removePolicy(context, conceptId)).toBe(false);
    expect((await listConcepts(context)).concepts).toHaveLength(1);
    expect((await listPolicies(context)).policies).toHaveLength(1);
  });

  it('counts a damaged concept record as failed and leaves it out', async () => {
    const context = await readyContext();
    const id = await saveConcept(context, FALCON);
    const raw = (await getRaw(context.db, STORE.customTerms, id)) as Record<
      string,
      unknown
    >;
    await putRaw(context.db, STORE.customTerms, { ...raw, profile: 7 });
    const { concepts, failed } = await listConcepts(context);
    expect(concepts).toEqual([]);
    expect(failed).toBe(1);
    // The value rules never count it.
    expect((await listPolicies(context)).failed).toBe(0);
  });
});
