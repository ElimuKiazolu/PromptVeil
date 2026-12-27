/**
 * Checks a stand-in the user chose for a value (FB-3). It must be as safe
 * as a generated one where the type allows a check: an email at a domain
 * that can never receive mail, a phone number in a fiction range or one no
 * region allocates, a card number a payment processor publishes for
 * testing, an ID with a valid format and check digit. Errors stop it from
 * being saved; warnings are shown and the user decides.
 */
import { validateCard } from '../detect/validators/card.ts';
import { isValidEmail } from '../detect/validators/email.ts';
import { validateIban } from '../detect/validators/iban.ts';
import { isTestCard } from '../detect/validators/reserved-values.ts';
import type { EntityType } from '../../shared/entities.ts';
import { isIssuableId, isWellFormedStandIn } from './engine.ts';
import type { StandInRequest } from './types.ts';

/** Reasons a chosen stand-in is refused (errors) or questioned (warnings). */
export type StandInProblem =
  /** Nothing typed. */
  | 'empty'
  /** Longer than any stand-in needs to be. */
  | 'too-long'
  /** The stand-in is the real value itself. */
  | 'same-as-real'
  /** An email at a domain that can receive mail. */
  | 'email-deliverable'
  /** A phone number that could reach someone. */
  | 'phone-dialable'
  /** A card number no payment processor publishes for testing. */
  | 'card-not-test'
  /** Wrong format or check digit for the type. */
  | 'invalid-format'
  /** Own stand-ins are not offered for this type (dates of birth). */
  | 'unsupported'
  /** Equals another real value or stand-in in use (checked by the caller). */
  | 'collides'
  /** Warning: an ID that could have been issued to a real person. */
  | 'looks-issued'
  /** Warning: a bank account number that may exist. */
  | 'may-reach-account';

export interface StandInCheck {
  readonly errors: readonly StandInProblem[];
  readonly warnings: readonly StandInProblem[];
}

export const MAX_OWN_STAND_IN = 256;

/** Domains and top-level domains that never receive mail (RFC 2606, 6761). */
const RESERVED_EMAIL_DOMAINS = ['example.com', 'example.org', 'example.net'];
const RESERVED_TLDS = ['test', 'example', 'invalid', 'localhost'];

export function isUndeliverableEmail(value: string): boolean {
  if (!isValidEmail(value)) return false;
  const domain = value.slice(value.lastIndexOf('@') + 1).toLowerCase();
  if (
    RESERVED_EMAIL_DOMAINS.some(
      (reserved) => domain === reserved || domain.endsWith(`.${reserved}`),
    )
  ) {
    return true;
  }
  const tld = domain.slice(domain.lastIndexOf('.') + 1);
  return RESERVED_TLDS.includes(tld);
}

function compact(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();
}

/** Types whose own stand-ins are free text (any non-empty text is safe). */
const FREE_TEXT: ReadonlySet<EntityType> = new Set<EntityType>([
  'PERSON',
  'ORG',
  'ADDRESS',
  'CUSTOM',
]);

export function checkOwnStandIn(
  request: Pick<
    StandInRequest,
    'type' | 'subtype' | 'country' | 'value' | 'normalised'
  >,
  standIn: string,
): StandInCheck {
  const full: StandInRequest = {
    ...request,
    number: 0,
    dateOffsetDays: 0,
    now: 0,
  };
  const errors: StandInProblem[] = [];
  const warnings: StandInProblem[] = [];
  const text = standIn.trim();
  if (text === '') return { errors: ['empty'], warnings };
  if (text.length > MAX_OWN_STAND_IN) return { errors: ['too-long'], warnings };
  if (compact(text) === compact(request.value)) errors.push('same-as-real');
  switch (request.type) {
    case 'EMAIL':
      if (!isUndeliverableEmail(text)) errors.push('email-deliverable');
      break;
    case 'PHONE':
      if (!isWellFormedStandIn(full, text)) {
        errors.push('phone-dialable');
      }
      break;
    case 'CARD': {
      const card = validateCard(text);
      if (!card.valid || !isTestCard(card.digits)) errors.push('card-not-test');
      break;
    }
    case 'BANK': {
      const iban = validateIban(text);
      if (!iban.valid) errors.push('invalid-format');
      else warnings.push('may-reach-account');
      break;
    }
    case 'NATIONAL_ID':
      if (request.subtype === null || !isWellFormedStandIn(full, text)) {
        errors.push('invalid-format');
      } else if (isIssuableId(request.subtype, text)) {
        warnings.push('looks-issued');
      }
      break;
    case 'DOB':
      errors.push('unsupported');
      break;
    default:
      if (!FREE_TEXT.has(request.type) && !isWellFormedStandIn(full, text)) {
        errors.push('invalid-format');
      }
      break;
  }
  return { errors, warnings };
}
