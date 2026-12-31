import { describe, expect, it } from 'vitest';
import { createRestoreMatcher } from '@/src/core/restore/index.ts';
import type { StandInMapping } from '@/src/core/restore/index.ts';
import { variantsFor } from '@/src/core/restore/variants.ts';
import { restoredGroups } from '@/src/content/restore-log.ts';

// Fictional values (spec examples and published test numbers).
const MAPPINGS: StandInMapping[] = [
  {
    standIn: 'Amanda Reyes',
    real: 'Priya Venkataraman',
    boundary: 'word',
    entity: 'PERSON',
  },
  // The whole name's parts (vault-session partMappings): no type of their own.
  { standIn: 'Amanda', real: 'Priya', boundary: 'name' },
  { standIn: 'Reyes', real: 'Venkataraman', boundary: 'name' },
  {
    standIn: 'amanda.r@example.net',
    real: 'priya.v@example.com',
    boundary: 'email',
    entity: 'EMAIL',
  },
  {
    standIn: '4000 0566 5566 5556',
    real: '4111 1111 1111 1111',
    boundary: 'word',
    entity: 'CARD',
    variants: variantsFor('CARD', '4000 0566 5566 5556', '4111111111111111'),
  },
];

const groups = (text: string) =>
  restoredGroups(createRestoreMatcher(MAPPINGS).find(text));

describe('restoredGroups', () => {
  it('logs name parts as names and a card last four as the card', () => {
    expect(
      groups(
        'Hi Amanda, I wrote to Amanda Reyes at amanda.r@example.net. ' +
          'The card ending 5556 (4000 0566 5566 5556) paid.',
      ),
    ).toEqual([
      { type: 'PERSON', standIns: ['Amanda', 'Amanda Reyes'] },
      { type: 'EMAIL', standIns: ['amanda.r@example.net'] },
      { type: 'CARD', standIns: ['4000 0566 5566 5556'] },
    ]);
  });

  it('counts a value written several times once', () => {
    expect(groups('Amanda, Amanda and AMANDA.')).toEqual([
      { type: 'PERSON', standIns: ['Amanda'] },
    ]);
  });

  it('keeps a value of unknown type as a custom term', () => {
    expect(
      restoredGroups([{ start: 0, end: 4, standIn: 'Orca', real: 'Kestrel' }]),
    ).toEqual([{ type: 'CUSTOM', standIns: ['Orca'] }]);
  });
});
