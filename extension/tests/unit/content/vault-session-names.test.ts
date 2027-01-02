import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it } from 'vitest';
import { conversationIdFromUrl } from '@/src/adapters/chatgpt.ts';
import { registerVaultHandlers } from '@/src/background/vault-host.ts';
import {
  createVaultSession,
  type VaultSession,
} from '@/src/content/vault-session.ts';
import {
  createVaultService,
  type VaultService,
} from '@/src/core/vault/service.ts';
import { emailNameParts } from '@/src/core/names/email-parts.ts';
import { nameParts } from '@/src/core/names/parts.ts';
import { issueStandIns, type IssuedStandIn } from '@/src/core/pipeline.ts';
import { createRestoreMatcher } from '@/src/core/restore/index.ts';
import { createMessenger, PROTOCOL } from '@/src/shared/messaging.ts';
import type { CommitRequest, MaskItem } from '@/src/shared/vault-protocol.ts';
import { webCrypto } from '../core/vault/harness.ts';
import { FakeExtension } from '../extension-fakes.ts';

const CONV_URL = 'https://chatgpt.com/c/6800a1b2-c3d4-4e5f-8a9b-0c1d2e3f4a5b';

// Fixture-style names (tests/fixtures/identities.json) and made-up ones.
const person = (value: string): MaskItem => ({
  type: 'PERSON',
  subtype: null,
  country: null,
  value,
  normalised: value.toLowerCase(),
});

const services: VaultService[] = [];
const sessions: VaultSession[] = [];

afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
  for (const service of services.splice(0)) service.close();
});

function setUp(): {
  open: (url?: string) => VaultSession;
  sent: CommitRequest['entries'][];
} {
  const ext = new FakeExtension();
  const vault = createVaultService({
    idb: new IDBFactory(),
    crypto: webCrypto,
  });
  services.push(vault);
  registerVaultHandlers({
    messenger: createMessenger(PROTOCOL, ext.background),
    vault,
    tabs: ext.tabs,
  });
  const sent: CommitRequest['entries'][] = [];
  const open = (url = CONV_URL): VaultSession => {
    const tab = ext.openTab(url);
    const messenger = createMessenger(PROTOCOL, tab.runtime);
    const session = createVaultSession({
      adapter: {
        id: 'chatgpt',
        getConversationId: () => conversationIdFromUrl(new URL(tab.url)),
      },
      messenger: {
        send: (name, request, options) => {
          if (name === 'vault.commit') {
            sent.push((request as CommitRequest).entries);
          }
          return messenger.send(name, request, options);
        },
      },
      beforePublish: () => undefined,
      randomUUID: () => crypto.randomUUID(),
    });
    sessions.push(session);
    session.checkConversation();
    return session;
  };
  return { open, sent };
}

/** Fixed stand-ins, so the parts are known. */
function maskAs(
  session: VaultSession,
  items: MaskItem[],
  standIns: string[],
): Promise<IssuedStandIn[]> {
  return session.mask(items, (vault) =>
    issueStandIns(items, vault, {
      standIn: (request) => {
        const value =
          standIns[items.findIndex((i) => i.value === request.value)] ?? '';
        return {
          value,
          normalised: value.toLowerCase(),
          reserved: false,
          locale: 'en_GB',
          parts: nameParts(value),
        };
      },
      fits: () => true,
      now: 0,
    }),
  );
}

const settle = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

describe('PERSON mappings in the session', () => {
  it('restore single name parts, paired by position, when each stands for one real part', async () => {
    const { open, sent } = setUp();
    const session = open();
    await settle();
    await maskAs(
      session,
      [person('Harriet Pemberton'), person('Robin Pemberton')],
      ['Olivia Hughes', 'Ellis Hughes'],
    );
    // The parts went to the vault with the stand-ins.
    expect(sent[0]?.map((entry) => [entry.variants, entry.locale])).toEqual([
      [['Olivia', 'Hughes'], 'en_GB'],
      [['Ellis', 'Hughes'], 'en_GB'],
    ]);
    const matcher = createRestoreMatcher(session.source.mappings());
    const restore = (text: string) => {
      let out = text;
      for (const found of matcher.find(text).reverse()) {
        out = out.slice(0, found.start) + found.real + out.slice(found.end);
      }
      return out;
    };
    expect(restore('Olivia Hughes and Ellis Hughes')).toBe(
      'Harriet Pemberton and Robin Pemberton',
    );
    // "Hughes" stands for one real part (Pemberton) only.
    expect(restore('Dear Olivia, Mr Hughes and ELLIS')).toBe(
      'Dear Harriet, Mr Pemberton and ROBIN',
    );
    // Written in another case, a part is an ordinary word.
    expect(restore('olivia said')).toBe('olivia said');
    expect(
      session
        .issued()
        .map((value) => value.standIn)
        .sort(),
    ).toEqual(['Ellis Hughes', 'Olivia Hughes']);
  });

  it('restore an address written shorter or in another layout (P13 finding)', async () => {
    const { open } = setUp();
    const session = open();
    await settle();
    const address: MaskItem = {
      type: 'ADDRESS',
      subtype: null,
      country: 'GB',
      value: '60 Kestrel Lane, Sheffield S11 1AB',
      normalised: '60 kestrel lane, sheffield s11 1ab',
    };
    await maskAs(session, [address], ['51 Wheatley Lane, Sheffield O05 9QE']);
    const matcher = createRestoreMatcher(session.source.mappings());
    const restore = (text: string) => {
      let out = text;
      for (const found of matcher.find(text).reverse()) {
        out = out.slice(0, found.start) + found.real + out.slice(found.end);
      }
      return out;
    };
    expect(restore('Subject: broken boiler at 51 Wheatley Lane')).toBe(
      'Subject: broken boiler at 60 Kestrel Lane',
    );
    expect(restore('51 Wheatley Lane,\nSheffield, O05 9QE')).toBe(
      '60 Kestrel Lane,\nSheffield, S11 1AB',
    );
    expect(restore('the flat on Wheatley Lane')).toBe(
      'the flat on Kestrel Lane',
    );
    expect(restore('51 Wheatley Lane, Sheffield O05 9QE')).toBe(
      '60 Kestrel Lane, Sheffield S11 1AB',
    );
    // The kept city and a lone house number stay as written.
    expect(restore('Sheffield, at number 51')).toBe('Sheffield, at number 51');
  });

  it('restore a whole name joined into one word, never part by part (P8.3 fix)', async () => {
    const { open } = setUp();
    const session = open();
    await settle();
    await maskAs(session, [person('Priya Venkataraman')], ['Shania Heller']);
    const matcher = createRestoreMatcher(session.source.mappings());
    const restore = (text: string) => {
      let out = text;
      for (const found of matcher.find(text).reverse()) {
        out = out.slice(0, found.start) + found.real + out.slice(found.end);
      }
      return out;
    };
    expect(restore('Memory: shania-Heller.md')).toBe(
      'Memory: priya-Venkataraman.md',
    );
    expect(restore('shania_heller and shaniaheller')).toBe(
      'priya_venkataraman and priyavenkataraman',
    );
    expect(restore('dear shania heller')).toBe('dear priya venkataraman');
    expect(matcher.countOccurrences('see shania-heller.md')).toBe(1);
  });

  it('restore a stand-in of another chat of the site (the AI memory), whole and joined (P8.3 fix)', async () => {
    const { open } = setUp();
    const first = open();
    await settle();
    await maskAs(first, [person('Priya Venkataraman')], ['Edith Gallacher']);
    // A new chat, where the AI recalls the person from its memory.
    const second = open(
      'https://chatgpt.com/c/7900b2c3-d4e5-4f60-9b0c-1d2e3f4a5b6c',
    );
    await settle();
    expect(
      createRestoreMatcher(second.source.mappings()).find(
        'Updated memory edith-gallacher.md',
      ),
    ).toEqual([]);
    expect(
      await second.lookupForeign(['edith-gallacher', 'Nobody Here']),
    ).toEqual({ matched: 1, ambiguous: 0 });
    const matcher = createRestoreMatcher(second.source.mappings());
    const restore = (text: string) => {
      let out = text;
      for (const found of matcher.find(text).reverse()) {
        out = out.slice(0, found.start) + found.real + out.slice(found.end);
      }
      return out;
    };
    expect(restore('Updated memory edith-gallacher.md')).toBe(
      'Updated memory priya-venkataraman.md',
    );
    expect(restore('Edith Gallacher works at the clinic.')).toBe(
      'Priya Venkataraman works at the clinic.',
    );
    // Restore only: never issued here, never given to the net.
    expect(second.isIssued('Edith Gallacher')).toBe(false);
    expect(second.issued()).toEqual([]);
    expect(
      second.source
        .mappings()
        .every((mapping) => (mapping.netForms ?? ['x']).length === 0),
    ).toBe(true);
    expect(second.knownStandInKeys().has('edithgallacher')).toBe(true);
  });

  it('skip a part that stands for two different real parts', async () => {
    const { open } = setUp();
    const session = open();
    await settle();
    await maskAs(
      session,
      [person('Harriet Pemberton'), person('Robin Hale')],
      ['Olivia Hughes', 'Ellis Hughes'],
    );
    const parts = session.source
      .mappings()
      .filter((mapping) => mapping.boundary === 'name')
      .map((mapping) => mapping.standIn)
      .sort();
    expect(parts).toEqual(['Ellis', 'Olivia']);
  });

  it('come back from the vault with their stored parts after a reload', async () => {
    const { open } = setUp();
    const first = open();
    await settle();
    await maskAs(
      first,
      [person('Dr. Harriet Pemberton')],
      ['Dr. Olivia Hughes'],
    );
    const second = open();
    for (let i = 0; i < 200 && second.state().status !== 'ready'; i += 1) {
      await settle();
    }
    expect(second.state().status).toBe('ready');
    const names = second.source
      .mappings()
      .filter((mapping) => mapping.boundary === 'name')
      .map((mapping) => [mapping.standIn, mapping.real]);
    expect(names.sort()).toEqual([
      ['Hughes', 'Pemberton'],
      ['Olivia', 'Harriet'],
    ]);
    // The request safety net checks the whole name, not single parts.
    for (const mapping of second.source.mappings()) {
      if (mapping.boundary === 'name') expect(mapping.netForms).toEqual([]);
    }
  });
});

describe('crypto mappings in the session', () => {
  it('restore a Base58 address only as written, others in any case', async () => {
    const { open } = setUp();
    const session = open();
    await settle();
    // Made-up values: the session only looks at their shape.
    const crypto = (value: string): MaskItem => ({
      type: 'CRYPTO',
      subtype: null,
      country: null,
      value,
      normalised: value,
    });
    const legacy = `1${'A'.repeat(32)}`;
    const ethereum = `0x${'ab'.repeat(20)}`;
    await maskAs(
      session,
      [crypto(`1${'B'.repeat(32)}`), crypto(`0x${'cd'.repeat(20)}`)],
      [legacy, ethereum],
    );
    const boundaries = new Map(
      session.source
        .mappings()
        .map((mapping) => [mapping.standIn, mapping.boundary]),
    );
    expect(boundaries.get(legacy)).toBe('exact');
    expect(boundaries.get(ethereum)).toBe('word');
  });
});

describe('DOB mappings in the session', () => {
  const dob: MaskItem = {
    type: 'DOB',
    subtype: null,
    country: null,
    value: '12/03/1990',
    normalised: '1990-03-12',
  };
  const maskDob = (session: VaultSession) =>
    session.mask([dob], (vault) =>
      issueStandIns([dob], vault, {
        standIn: () => ({
          value: '26/04/1990',
          normalised: '1990-04-26',
          reserved: false,
          locale: null,
          parts: ['DMY'],
        }),
        fits: () => true,
        now: 0,
      }),
    );

  it('store the order, count the stand-in date in any format as issued, and restore it after a reload', async () => {
    const { open, sent } = setUp();
    const session = open();
    await settle();
    expect(await maskDob(session)).toEqual([
      { value: '26/04/1990', variants: ['DMY'] },
    ]);
    expect(sent[0]?.map((entry) => entry.variants)).toEqual([['DMY']]);
    expect(session.isIssued('26/04/1990')).toBe(true);
    expect(session.isIssued('26 April 1990')).toBe(true);
    expect(session.isIssued('1990-04-26')).toBe(true);
    expect(session.isIssued('27 April 1990')).toBe(false);
    expect(session.isIssued('12/03/1990')).toBe(false);
    // Stored: the vault hands back the order with the stand-in.
    expect(await maskDob(session)).toEqual([
      { value: '26/04/1990', variants: ['DMY'] },
    ]);
    const reloaded = open();
    for (let i = 0; i < 200 && reloaded.state().status !== 'ready'; i += 1) {
      await settle();
    }
    expect(reloaded.state().status).toBe('ready');
    const matcher = createRestoreMatcher(reloaded.source.mappings());
    const [found] = matcher.find('Born April 26, 1990.');
    expect(found?.real).toBe('March 12, 1990');
  });
});

describe('names derived from email stand-ins (P6.5)', () => {
  // Made-up addresses; the stand-ins are reserved-domain addresses.
  const emailItem = (value: string): MaskItem => ({
    type: 'EMAIL',
    subtype: null,
    country: null,
    value,
    normalised: value.toLowerCase(),
  });

  function maskEmails(
    session: VaultSession,
    items: MaskItem[],
    standIns: string[],
    storeParts: boolean,
  ): Promise<IssuedStandIn[]> {
    return session.mask(items, (vault) =>
      issueStandIns(items, vault, {
        standIn: (request) => {
          const value =
            standIns[items.findIndex((i) => i.value === request.value)] ?? '';
          return {
            value,
            normalised: value.toLowerCase(),
            reserved: false,
            locale: 'en_GB',
            parts: storeParts ? emailNameParts(value) : [],
          };
        },
        fits: () => true,
        now: 0,
      }),
    );
  }

  const restorer = (session: VaultSession) => {
    const matcher = createRestoreMatcher(session.source.mappings());
    return (text: string) => {
      let out = text;
      for (const found of matcher.find(text).reverse()) {
        out = out.slice(0, found.start) + found.real + out.slice(found.end);
      }
      return out;
    };
  };

  it('store the stand-in pieces and restore a derived greeting', async () => {
    const { open, sent } = setUp();
    const session = open();
    await settle();
    await maskEmails(
      session,
      [emailItem('lee_park@example.com')],
      ['kai_hale@example.org'],
      true,
    );
    // Only the stand-in's pieces are stored with the mapping.
    expect(sent[0]?.map((entry) => entry.variants)).toEqual([['kai', 'hale']]);
    const restore = restorer(session);
    expect(restore('Hi Hale, thanks. Kai Hale, kai_hale@example.org')).toBe(
      'Hi Park, thanks. Lee Park, lee_park@example.com',
    );
    expect(restore('hale and hearty')).toBe('hale and hearty');
  });

  it('take the pieces from the stand-in for mappings stored without them', async () => {
    const { open } = setUp();
    const first = open();
    await settle();
    await maskEmails(
      first,
      [emailItem('lee.park@example.com')],
      ['kai.hale@example.org'],
      false,
    );
    const second = open();
    for (let i = 0; i < 200 && second.state().status !== 'ready'; i += 1) {
      await settle();
    }
    expect(restorer(second)('Dear Hale')).toBe('Dear Park');
  });

  it('restore a first name in its own spelling when the email has the same piece (release-gating run, 31 Dec)', async () => {
    const { open } = setUp();
    const session = open();
    await settle();
    // The onboarding's name and address, in the order of its prompt.
    const items = [
      person('Priya Venkataraman'),
      emailItem('priya.v@example.com'),
    ];
    const standIns = ['Cerys Montagu', 'cerys.m@example.org'];
    await session.mask(items, (vault) =>
      issueStandIns(items, vault, {
        standIn: (request) => {
          const value =
            standIns[items.findIndex((i) => i.value === request.value)] ?? '';
          return {
            value,
            normalised: value.toLowerCase(),
            reserved: false,
            locale: 'en_GB',
            parts: value.includes('@')
              ? emailNameParts(value)
              : nameParts(value),
          };
        },
        fits: () => true,
        now: 0,
      }),
    );
    const restore = restorer(session);
    expect(restore('Hi Cerys, thanks.')).toBe('Hi Priya, thanks.');
    expect(restore('Best wishes to Cerys Montagu (cerys.m@example.org).')).toBe(
      'Best wishes to Priya Venkataraman (priya.v@example.com).',
    );
  });

  it('never restore a piece that is a real name piece in the conversation', async () => {
    const { open } = setUp();
    const session = open();
    await settle();
    // The stand-in for one address uses "park", the real piece of the other.
    await maskEmails(
      session,
      [emailItem('lee_park@example.com'), emailItem('sam_ward@example.com')],
      ['kai_hale@example.org', 'tom_park@example.net'],
      true,
    );
    const restore = restorer(session);
    expect(restore('Hi Park')).toBe('Hi Park');
    expect(restore('Hi Hale')).toBe('Hi Park');
  });
});
