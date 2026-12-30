/**
 * The user's concepts (FB-1.4) between the service worker, which keeps
 * them in the vault (src/core/vault/concepts.ts), and the extension's
 * pages and site tabs. Only the options page changes them; a site's tab
 * reads them to match its prompts. Concepts can be confidential: they
 * travel only in replies to the page or tab that asked; the notice to
 * other tabs carries nothing but its name.
 */
import {
  isConceptAction,
  MAX_CONCEPT_STAND_IN,
  MAX_CONCEPTS,
  MAX_DESCRIPTION,
  MAX_EXAMPLE,
  MAX_EXAMPLES,
  MAX_KEYWORD,
  MAX_KEYWORDS,
  MAX_LABEL,
  type Concept,
  type NewConcept,
} from '../core/concepts/types.ts';
import type { ProtocolSpec } from './messaging.ts';
import { isVaultFailure, type VaultFailure } from './vault-protocol.ts';

export type ConceptListResponse =
  { status: 'ok'; concepts: Concept[]; failed: number } | VaultFailure;

export type ConceptSaveResponse = { status: 'ok'; id: string } | VaultFailure;

export type ConceptRemoveResponse =
  { status: 'ok'; removed: boolean } | VaultFailure;

export interface ConceptSaveRequest {
  readonly concept: NewConcept;
  /** A change to this concept; absent for a new one. */
  readonly id?: string;
}

export interface ConceptProtocol {
  'concept.list': {
    request: Record<string, never>;
    response: ConceptListResponse;
  };
  'concept.save': {
    request: ConceptSaveRequest;
    response: ConceptSaveResponse;
  };
  'concept.remove': {
    request: { id: string };
    response: ConceptRemoveResponse;
  };
}

/** Service worker → tabs: the concepts changed; ask again. */
export interface ConceptNotice {
  name: 'concept.changed';
}

type Fields = Record<string, unknown>;

function isObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null;
}

const PROFILE_ID = /^[a-z0-9-]{1,40}$/u;
const ID = /^[0-9a-f-]{8,64}$/u;

function isTexts(value: unknown, max: number, length: number): boolean {
  return (
    Array.isArray(value) &&
    value.length <= max &&
    value.every((v) => typeof v === 'string' && v.length <= length)
  );
}

export function isNewConcept(value: unknown): value is NewConcept {
  return (
    isObject(value) &&
    typeof value.label === 'string' &&
    value.label.length > 0 &&
    value.label.length <= MAX_LABEL &&
    typeof value.description === 'string' &&
    value.description.length <= MAX_DESCRIPTION &&
    isTexts(value.keywords, MAX_KEYWORDS, MAX_KEYWORD) &&
    isTexts(value.examples, MAX_EXAMPLES, MAX_EXAMPLE) &&
    isConceptAction(value.action) &&
    typeof value.standIn === 'string' &&
    value.standIn.length > 0 &&
    value.standIn.length <= MAX_CONCEPT_STAND_IN &&
    (value.profile === null ||
      (typeof value.profile === 'string' && PROFILE_ID.test(value.profile)))
  );
}

function isConcept(value: unknown): value is Concept {
  if (!isNewConcept(value) || !isObject(value)) return false;
  const fields: Fields = value;
  return (
    typeof fields.id === 'string' &&
    ID.test(fields.id) &&
    typeof fields.createdAt === 'number'
  );
}

function isEmptyRequest(value: unknown): value is Record<string, never> {
  return isObject(value) && Object.keys(value).length === 0;
}

export const CONCEPT_PROTOCOL: ProtocolSpec<ConceptProtocol> = {
  'concept.list': {
    request: isEmptyRequest,
    response: (value): value is ConceptListResponse =>
      isObject(value) &&
      (value.status === 'ok'
        ? Array.isArray(value.concepts) &&
          value.concepts.length <= MAX_CONCEPTS &&
          value.concepts.every(isConcept) &&
          typeof value.failed === 'number'
        : isVaultFailure(value)),
  },
  'concept.save': {
    request: (value): value is ConceptSaveRequest =>
      isObject(value) &&
      isNewConcept(value.concept) &&
      (value.id === undefined ||
        (typeof value.id === 'string' && ID.test(value.id))),
    response: (value): value is ConceptSaveResponse =>
      isObject(value) &&
      (value.status === 'ok'
        ? typeof value.id === 'string' && ID.test(value.id)
        : isVaultFailure(value)),
  },
  'concept.remove': {
    request: (value): value is { id: string } =>
      isObject(value) && typeof value.id === 'string' && ID.test(value.id),
    response: (value): value is ConceptRemoveResponse =>
      isObject(value) &&
      (value.status === 'ok'
        ? typeof value.removed === 'boolean'
        : isVaultFailure(value)),
  },
};

export function isConceptNotice(value: unknown): value is ConceptNotice {
  return isObject(value) && value.name === 'concept.changed';
}
