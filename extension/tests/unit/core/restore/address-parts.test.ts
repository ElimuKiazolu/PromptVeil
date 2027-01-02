import { describe, expect, it } from 'vitest';
import { addressParts } from '@/src/core/restore/address-parts.ts';

const pairs = (standIn: string, real: string): [string, string][] =>
  addressParts(standIn, real).map((part) => [part.standIn, part.real]);

describe('addressParts', () => {
  it('pairs each changed line, the changed words and the street without its number', () => {
    expect(
      pairs(
        '51 Wheatley Lane, Sheffield O05 9QE',
        '60 Kestrel Lane, Sheffield S11 1AB',
      ),
    ).toEqual([
      ['Sheffield O05 9QE', 'Sheffield S11 1AB'],
      ['51 Wheatley Lane', '60 Kestrel Lane'],
      ['Wheatley Lane', 'Kestrel Lane'],
      ['51 Wheatley', '60 Kestrel'],
      ['O05 9QE', 'S11 1AB'],
    ]);
  });

  it('keeps lines split by line breaks in step', () => {
    expect(
      pairs(
        'Flat 2\n14 Rookery Way\nYork YO31 5RW',
        'Flat 7\n3 Alder Row\nYork YO31 2QT',
      ),
    ).toContainEqual(['14 Rookery Way', '3 Alder Row']);
  });

  it('never pairs a single ordinary word or a short piece', () => {
    const found = pairs(
      '12 Church Road, Leeds LS6 2AB',
      '12 Kestrel Road, Leeds LS6 2AB',
    );
    expect(found.map(([standIn]) => standIn)).not.toContain('Church');
    expect(found).toContainEqual(['12 Church Road', '12 Kestrel Road']);
    expect(found).toContainEqual(['Church Road', 'Kestrel Road']);
    expect(pairs('5 Elm St, Bath', '7 Elm St, Bath')).toEqual([
      ['5 Elm St', '7 Elm St'],
    ]);
  });

  it('gives nothing when the lines do not pair up or nothing changed', () => {
    expect(pairs('1 A Road, Leeds', '1 A Road\nLeeds\nUK')).toEqual([]);
    expect(pairs('Leeds', 'Leeds')).toEqual([]);
  });

  it('never returns the whole stand-in (it restores as a whole already)', () => {
    expect(pairs('51 Wheatley Lane', '60 Kestrel Lane')).toEqual([
      ['Wheatley Lane', 'Kestrel Lane'],
      ['51 Wheatley', '60 Kestrel'],
    ]);
  });
});
