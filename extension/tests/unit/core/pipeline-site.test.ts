import { describe, expect, it } from 'vitest';
import {
  issueStandIns,
  type CommitEntry,
  type CommittedValue,
  type IssueVault,
  type SiteStandInOffer,
} from '@/src/core/pipeline.ts';
import type { MaskItem } from '@/src/shared/vault-protocol.ts';
import { testEngine } from '../word-lists.ts';

// Fictional names (fixture style).
const PRIYA: MaskItem = {
  type: 'PERSON',
  subtype: null,
  country: null,
  value: 'Priya Venkataraman',
  normalised: 'priya venkataraman',
};

const OFFER: SiteStandInOffer = {
  standIn: 'Aliza Hunt',
  variants: ['Aliza', 'Hunt'],
  locale: 'en_GB',
};

/** A vault offering the site's stand-in; `take` refuses stand-ins. */
function siteVault(
  take: (standIn: string) => boolean = () => false,
): IssueVault & { commits: CommitEntry[][] } {
  const commits: CommitEntry[][] = [];
  return {
    commits,
    prepare: (items) =>
      Promise.resolve({
        dateOffsetDays: 30,
        values: items.map((_, index) => ({
          kind: 'new' as const,
          seed: new Uint8Array(32).fill(index + 7),
          number: index + 1,
          site: OFFER,
        })),
      }),
    commit: (entries) => {
      commits.push([...entries]);
      return Promise.resolve({
        values: entries.map((entry): CommittedValue =>
          take(entry.standIn)
            ? { kind: 'taken' }
            : { kind: 'inserted', standIn: entry.standIn },
        ),
        missing: 0,
      });
    },
  };
}

const engine = testEngine();
const normalise = (_item: MaskItem, standIn: string) => standIn.toLowerCase();

describe("a site's stand-in (P8.4)", () => {
  it('is sent when it fits, with its parts as variants', async () => {
    const vault = siteVault();
    const counts = { fallbacks: 0, siteReused: 0, siteFallbacks: 0 };
    const [standIn] = await issueStandIns([PRIYA], vault, {
      standIn: engine.standIn,
      load: (requests) => engine.load(requests),
      fits: () => true,
      now: 0,
      counts,
      normalise,
    });
    expect(standIn).toEqual({
      value: 'Aliza Hunt',
      variants: ['Aliza', 'Hunt'],
    });
    expect(vault.commits[0]?.[0]).toMatchObject({
      standIn: 'Aliza Hunt',
      standInNormalised: 'aliza hunt',
      variants: ['Aliza', 'Hunt'],
      locale: 'en_GB',
    });
    expect(counts).toMatchObject({ siteReused: 1, siteFallbacks: 0 });
  });

  it('gives way to a generated one when it does not fit the prompt', async () => {
    const vault = siteVault();
    const counts = { fallbacks: 0, siteReused: 0, siteFallbacks: 0 };
    const [standIn] = await issueStandIns([PRIYA], vault, {
      standIn: engine.standIn,
      load: (requests) => engine.load(requests),
      fits: (_item, candidate) => candidate.value !== 'Aliza Hunt',
      now: 0,
      counts,
      normalise,
    });
    expect(standIn?.value).not.toBe('Aliza Hunt');
    expect(vault.commits).toHaveLength(1);
    expect(counts).toMatchObject({ siteReused: 0, siteFallbacks: 1 });
  });

  it('gives way to a generated one when the conversation has it taken', async () => {
    const vault = siteVault((standIn) => standIn === 'Aliza Hunt');
    const counts = { fallbacks: 0, siteReused: 0, siteFallbacks: 0 };
    const [standIn] = await issueStandIns([PRIYA], vault, {
      standIn: engine.standIn,
      load: (requests) => engine.load(requests),
      fits: () => true,
      now: 0,
      counts,
      normalise,
    });
    expect(standIn?.value).not.toBe('Aliza Hunt');
    expect(vault.commits.map((entries) => entries[0]?.standIn)).toEqual([
      'Aliza Hunt',
      standIn?.value,
    ]);
    expect(counts).toMatchObject({ siteReused: 0, siteFallbacks: 1 });
  });

  it('is not used without a normaliser', async () => {
    const vault = siteVault();
    const [standIn] = await issueStandIns([PRIYA], vault, {
      standIn: engine.standIn,
      load: (requests) => engine.load(requests),
      fits: () => true,
      now: 0,
    });
    expect(standIn?.value).not.toBe('Aliza Hunt');
  });
});
