import { describe, expect, it } from 'vitest';
import { assembleAddresses } from '@/src/core/detect/address/assemble.ts';
import type { Detection } from '@/src/shared/entities.ts';

/** Fictional addresses (real street patterns, made-up combinations). */
function find(text: string, places: string[] = [], rules: Detection[] = []) {
  const spans = places.map((place) => {
    const at = text.lastIndexOf(place);
    if (at === -1) throw new Error(`no ${place}`);
    return { start: at, end: at + place.length };
  });
  return assembleAddresses(text, { places: spans, rules }).map((found) => ({
    value: found.value,
    status: found.status,
  }));
}

const confirmed = (value: string) => ({ value, status: 'confirmed' });

describe('assembleAddresses: street evidence per country format', () => {
  it.each([
    // GB / US: number, name, street type; places, postcode, country after it.
    [
      'Send it to 12 Baker Street, Marylebone, London NW1 6XE please.',
      ['London'],
      '12 Baker Street, Marylebone, London NW1 6XE',
    ],
    [
      'She lives at 1600 Pennsylvania Avenue NW, Washington, DC 20500.',
      ['Washington'],
      '1600 Pennsylvania Avenue NW, Washington, DC 20500',
    ],
    [
      'Office at 350 5th Avenue, New York',
      ['New York'],
      '350 5th Avenue, New York',
    ],
    // FR: street type before the name, after the number.
    [
      'Meet at 12 rue de la Paix, 75002 Paris, France.',
      ['Paris'],
      '12 rue de la Paix, 75002 Paris, France',
    ],
    // DE / NL: street type written onto the name, number after.
    [
      'Adresse: Musterstraße 12, 10115 Berlin',
      ['Berlin'],
      'Musterstraße 12, 10115 Berlin',
    ],
    [
      'Kerkstraat 12, 1017 GL Amsterdam',
      ['Amsterdam'],
      'Kerkstraat 12, 1017 GL Amsterdam',
    ],
    // IT / ES / BR: street type and name, then the number.
    ['Via Roma 10, 00184 Rome', ['Rome'], 'Via Roma 10, 00184 Rome'],
    [
      'Calle Mayor, 5, 28013 Madrid',
      ['Madrid'],
      'Calle Mayor, 5, 28013 Madrid',
    ],
    [
      'Rua Augusta, 123, São Paulo',
      ['São Paulo'],
      'Rua Augusta, 123, São Paulo',
    ],
  ])('%s', (text, places, address) => {
    expect(find(text, places)).toEqual([confirmed(address)]);
  });

  it('takes a unit before the street and the next line of places and postcode', () => {
    expect(
      find('Flat 3, 221B Baker St\nLondon NW1 6XE\nThanks!', ['London']),
    ).toEqual([confirmed('Flat 3, 221B Baker St\nLondon NW1 6XE')]);
  });

  it('stops at words that are not part of an address', () => {
    expect(
      find('Deliver to 12 Baker Street, London and call me', ['London']),
    ).toEqual([confirmed('12 Baker Street, London')]);
    expect(find('12 Baker Street. Then turn left', [])).toEqual([
      confirmed('12 Baker Street'),
    ]);
  });

  it('never runs into a value the rules found', () => {
    const text = 'Visit 12 Baker Street, London 07400 123456';
    const phone: Detection = {
      type: 'PHONE',
      subtype: null,
      country: 'GB',
      start: text.indexOf('07400'),
      end: text.length,
      value: '07400 123456',
      confidence: 0.9,
      validated: true,
      source: 'rule',
      status: 'confirmed',
      alternatives: [],
    };
    expect(find(text, ['London'], [phone])).toEqual([
      confirmed('12 Baker Street, London'),
    ]);
  });
});

describe('assembleAddresses: what is not an address', () => {
  it('never masks a place on its own', () => {
    expect(find('I live in Leeds and love it.', ['Leeds'])).toEqual([]);
    expect(find('Flights from Paris to Rome', ['Paris', 'Rome'])).toEqual([]);
  });

  it('needs a street type: a number before ordinary words is not a street', () => {
    expect(find('I have 3 Brothers and 2 Sisters')).toEqual([]);
    expect(find('My Spring 12 collection')).toEqual([]);
  });

  it('reads a street type found only in the long lists as possible', () => {
    expect(find('Top 10 Golf Course tips')).toEqual([
      { value: '10 Golf Course', status: 'possible' },
    ]);
  });

  it('confirms a distinctive postcode right after a place, alone', () => {
    expect(find('Office: London EC1A 1BB', ['London'])).toEqual([
      confirmed('London EC1A 1BB'),
    ]);
    // A bare 5-digit number after a place is not enough.
    expect(find('Paris 75002', ['Paris'])).toEqual([]);
  });
});
