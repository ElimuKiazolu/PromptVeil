import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it } from 'vitest';
import { registerPolicyHandlers } from '@/src/background/policy-host.ts';
import { createPolicyClient, PolicyError } from '@/src/content/policies.ts';
import {
  createVaultService,
  type VaultService,
} from '@/src/core/vault/service.ts';
import { createMessenger, PROTOCOL } from '@/src/shared/messaging.ts';
import { parseSettings } from '@/src/shared/settings-store.ts';
import { webCrypto } from '../core/vault/harness.ts';
import { FakeExtension } from '../extension-fakes.ts';

const vaults: VaultService[] = [];

afterEach(() => {
  for (const vault of vaults.splice(0)) vault.close();
});

function setUp(withHandlers = true) {
  const ext = new FakeExtension();
  if (withHandlers) {
    const vault = createVaultService({
      idb: new IDBFactory(),
      crypto: webCrypto,
    });
    vaults.push(vault);
    registerPolicyHandlers({
      messenger: createMessenger(PROTOCOL, ext.background),
      vault,
      tabs: ext.tabs,
      origin: 'chrome-extension://test-id/',
      readSettings: () => Promise.resolve(parseSettings({})),
    });
  }
  const tab = ext.openTab('https://chatgpt.com/');
  return {
    ext,
    client: (profile?: () => string) =>
      createPolicyClient({
        site: 'chatgpt',
        messenger: createMessenger(PROTOCOL, tab.runtime),
        runtime: tab.runtime,
        ...(profile === undefined ? {} : { profile }),
      }),
  };
}

describe('the tab’s rule client', () => {
  it('reads the rules, and again after saving one', async () => {
    const { client } = setUp();
    const rules = client();
    expect((await rules.ready()).size).toBe(0);
    await rules.save({
      list: 'always_mask',
      type: 'PERSON',
      subtype: null,
      value: 'Priya Venkataraman',
      normalised: 'priya venkataraman',
      scope: 'chatgpt',
      standIn: 'Dana Reed',
    });
    const index = await rules.ready();
    expect(index.find('PERSON', 'priya venkataraman')?.standIn).toBe(
      'Dana Reed',
    );
    expect(rules.current()).toBe(index);
    rules.dispose();
  });

  it('rejects when the rules cannot be read (a send waiting on it is blocked)', async () => {
    const { client } = setUp(false);
    const rules = client();
    await expect(rules.ready()).rejects.toBeInstanceOf(PolicyError);
    rules.dispose();
  });

  it("follows the site's active work profile at once", async () => {
    const { client } = setUp();
    const state = { profile: 'personal' };
    const rules = client(() => state.profile);
    await rules.save({
      list: 'always_mask',
      type: 'CUSTOM',
      subtype: null,
      value: 'Project Falcon',
      normalised: 'Project Falcon',
      scope: 'everywhere',
      standIn: null,
      match: 'word',
      profile: 'work-acme',
    });
    expect((await rules.ready()).terms('always_mask')).toEqual([]);
    state.profile = 'work-acme';
    expect(
      (await rules.ready()).terms('always_mask').map((rule) => rule.value),
    ).toEqual(['Project Falcon']);
    rules.dispose();
  });
});
