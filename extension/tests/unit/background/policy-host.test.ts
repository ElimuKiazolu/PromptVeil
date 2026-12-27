import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it } from 'vitest';
import { registerPolicyHandlers } from '@/src/background/policy-host.ts';
import {
  createVaultService,
  type VaultService,
} from '@/src/core/vault/service.ts';
import {
  createMessenger,
  listenForNotices,
  PROTOCOL,
} from '@/src/shared/messaging.ts';
import {
  isPolicyNotice,
  type PolicySaveRequest,
} from '@/src/shared/policy-protocol.ts';
import type { Settings } from '@/src/shared/settings.ts';
import { parseSettings } from '@/src/shared/settings-store.ts';
import { webCrypto } from '../core/vault/harness.ts';
import { FakeExtension } from '../extension-fakes.ts';

/** Fictional value. */
const RULE: PolicySaveRequest = {
  list: 'never_mask',
  type: 'EMAIL',
  subtype: null,
  value: 'robin_hale@example.com',
  normalised: 'robin_hale@example.com',
  scope: 'everywhere',
  standIn: null,
};

const vaults: VaultService[] = [];

afterEach(() => {
  for (const vault of vaults.splice(0)) vault.close();
});

function setUp(settings: Settings = parseSettings({})) {
  const ext = new FakeExtension();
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
    readSettings: () => Promise.resolve(settings),
  });
  const open = (url: string) => {
    const tab = ext.openTab(url);
    return { tab, client: createMessenger(PROTOCOL, tab.runtime) };
  };
  const page = (url: string) =>
    createMessenger(PROTOCOL, ext.openPage(url).runtime);
  return { open, page };
}

describe('the service worker rule handlers', () => {
  it('saves a rule, lists it for the site, and tells the other tabs', async () => {
    const { open } = setUp();
    const claude = open('https://claude.ai/new');
    const chatgpt = open('https://chatgpt.com/');
    const heard: unknown[] = [];
    listenForNotices(chatgpt.tab.runtime, isPolicyNotice, (notice) => {
      heard.push(notice);
    });
    const saved = await claude.client.send('policy.save', RULE);
    expect(saved.ok && saved.value.status).toBe('ok');
    const listed = await chatgpt.client.send('policy.list', {});
    expect(
      listed.ok && listed.value.status === 'ok'
        ? listed.value.policies.map((policy) => policy.value)
        : null,
    ).toEqual(['robin_hale@example.com']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(heard).toEqual([{ name: 'policy.changed' }]);
  });

  it("keeps a site's rules to that site", async () => {
    const { open } = setUp();
    const claude = open('https://claude.ai/new');
    const gemini = open('https://gemini.google.com/app');
    await claude.client.send('policy.save', { ...RULE, scope: 'claude' });
    const listed = await gemini.client.send('policy.list', {});
    expect(
      listed.ok && listed.value.status === 'ok' ? listed.value.policies : null,
    ).toEqual([]);
    // And a tab cannot write another site's rules, or remove them.
    const forbidden = await gemini.client.send('policy.save', {
      ...RULE,
      scope: 'claude',
    });
    expect(forbidden.ok && forbidden.value).toEqual({
      status: 'error',
      code: 'forbidden',
    });
    const own = await claude.client.send('policy.list', {});
    const id =
      own.ok && own.value.status === 'ok' ? own.value.policies[0]?.id : null;
    if (id === null || id === undefined) throw new Error('no rule');
    const removed = await gemini.client.send('policy.remove', { id });
    expect(removed.ok && removed.value).toEqual({
      status: 'ok',
      removed: false,
    });
    const mine = await claude.client.send('policy.remove', { id });
    expect(mine.ok && mine.value).toEqual({ status: 'ok', removed: true });
  });

  it('refuses requests from pages that are not a site', async () => {
    const { open } = setUp();
    const other = open('https://example.com/');
    const listed = await other.client.send('policy.list', {});
    expect(listed.ok && listed.value).toEqual({
      status: 'error',
      code: 'forbidden',
    });
  });

  it('counts how a profile switch changes the rules, for the popup and options only', async () => {
    const work = {
      id: 'work-acme',
      name: 'Work: Acme',
      typePolicies: {},
    };
    const { open, page } = setUp(parseSettings({ profiles: [work] }));
    const options = open('chrome-extension://test-id/options.html');
    // The work profile sends a value as written and lacks a term.
    await options.client.send('policy.save', { ...RULE, profile: 'work-acme' });
    await options.client.send('policy.save', {
      ...RULE,
      list: 'always_mask',
      type: 'CUSTOM',
      value: 'Project Saltmarsh',
      normalised: 'Project Saltmarsh',
      profile: 'personal',
    });
    const popup = page('chrome-extension://test-id/popup.html');
    const request = {
      site: 'chatgpt',
      from: 'personal',
      to: 'work-acme',
    } as const;
    const weaker = await popup.send('policy.compare', request);
    expect(weaker.ok && weaker.value).toEqual({
      status: 'ok',
      values: 1,
      terms: 1,
    });
    const back = await popup.send('policy.compare', {
      ...request,
      from: 'work-acme',
      to: 'personal',
    });
    expect(back.ok && back.value).toEqual({
      status: 'ok',
      values: 0,
      terms: 0,
    });
    const site = open('https://chatgpt.com/');
    const refused = await site.client.send('policy.compare', request);
    expect(refused.ok && refused.value).toEqual({
      status: 'error',
      code: 'forbidden',
    });
  });
});
