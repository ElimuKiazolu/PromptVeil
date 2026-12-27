import { describe, expect, it } from 'vitest';
import { normaliseReal } from '@/src/core/detect/normal-form.ts';
import {
  checkOwnStandIn,
  isUndeliverableEmail,
} from '@/src/core/surrogate/own.ts';
import type { EntitySubtype, EntityType } from '@/src/shared/entities.ts';
import type { CountryCode } from '@/src/shared/country.ts';

function item(
  type: EntityType,
  value: string,
  subtype: EntitySubtype | null = null,
  country: CountryCode | null = null,
) {
  return {
    type,
    subtype,
    country,
    value,
    normalised: normaliseReal(type, subtype, country, value),
  };
}

describe('own stand-ins (FB-3)', () => {
  it('takes emails only at domains that never receive mail', () => {
    expect(isUndeliverableEmail('dana.reed@example.org')).toBe(true);
    expect(isUndeliverableEmail('dana@mail.example.com')).toBe(true);
    expect(isUndeliverableEmail('dana@team.test')).toBe(true);
    expect(isUndeliverableEmail('dana@gmail.com')).toBe(false);
    expect(isUndeliverableEmail('not an email')).toBe(false);
    const real = item('EMAIL', 'robin_hale@example.com');
    expect(checkOwnStandIn(real, 'dana@gmail.com').errors).toEqual([
      'email-deliverable',
    ]);
    expect(checkOwnStandIn(real, 'dana@example.net')).toEqual({
      errors: [],
      warnings: [],
    });
  });

  it('refuses the real value itself and empty or overlong text', () => {
    const real = item('EMAIL', 'robin_hale@example.com');
    expect(checkOwnStandIn(real, ' ROBIN_HALE@example.com ').errors).toContain(
      'same-as-real',
    );
    expect(checkOwnStandIn(real, '   ').errors).toEqual(['empty']);
    expect(
      checkOwnStandIn(real, `${'a'.repeat(300)}@example.org`).errors,
    ).toEqual(['too-long']);
  });

  it('takes phone numbers from a fiction range, not dialable ones', () => {
    // libphonenumber's example UK mobile, and an Ofcom drama number.
    const real = item('PHONE', '07400 123456', null, 'GB');
    expect(checkOwnStandIn(real, '07700 900123').errors).toEqual([]);
    expect(checkOwnStandIn(real, '07400 654321').errors).toEqual([
      'phone-dialable',
    ]);
  });

  it('takes card numbers only from published test numbers', () => {
    // Braintree's Visa test number is detected as a real card in tests;
    // Stripe's 4242… is a published test number.
    const real = item('CARD', '4111 1111 1111 1111');
    expect(checkOwnStandIn(real, '4242 4242 4242 4242').errors).toEqual([]);
    expect(checkOwnStandIn(real, '4000 0000 0000 0001').errors).toEqual([
      'card-not-test',
    ]);
  });

  it('checks an ID format and check digit, and questions issuable ones', () => {
    // HMRC's example NINO and a TN (never issued) one.
    const real = item('NATIONAL_ID', 'AB 12 34 56 C', 'UK_NINO', 'GB');
    expect(checkOwnStandIn(real, 'TN 31 82 57 C')).toEqual({
      errors: [],
      warnings: [],
    });
    expect(checkOwnStandIn(real, 'CE 31 82 57 C').warnings).toEqual([
      'looks-issued',
    ]);
    expect(checkOwnStandIn(real, '12 34 56').errors).toEqual([
      'invalid-format',
    ]);
  });

  it('warns that an IBAN may exist, refuses an invalid one', () => {
    const real = item('BANK', 'GB82 WEST 1234 5698 7654 32', 'IBAN', 'GB');
    expect(
      checkOwnStandIn(real, 'GB33 BUKB 2020 1555 5555 55').warnings,
    ).toEqual(['may-reach-account']);
    expect(checkOwnStandIn(real, 'GB00 BUKB 2020 1555 5555 55').errors).toEqual(
      ['invalid-format'],
    );
  });

  it('takes any name for people and organisations; no own dates of birth', () => {
    expect(
      checkOwnStandIn(item('PERSON', 'Priya Venkataraman'), 'Dana Reed'),
    ).toEqual({
      errors: [],
      warnings: [],
    });
    expect(
      checkOwnStandIn(item('DOB', '14/07/1986', null, 'GB'), '01/01/1980')
        .errors,
    ).toEqual(['unsupported']);
  });
});
