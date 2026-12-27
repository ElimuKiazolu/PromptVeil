/**
 * The user's per-value rules between a site's content script and the
 * service worker, which keeps them in the vault (src/core/vault/policies.ts).
 * A tab sees and changes only the rules for every site and for its own site
 * (the service worker reads the site from the sender, never from the
 * request). Rules hold real values: they travel only in these replies to
 * the tab that asked; the notice to other tabs carries nothing but its name.
 */
import {
  isPolicyScope,
  type PolicyList,
  type PolicyScope,
  type ValuePolicy,
} from '../core/policy/types.ts';
import {
  isEntitySubtype,
  isEntityType,
  type EntitySubtype,
  type EntityType,
} from './entities.ts';
import type { ProtocolSpec } from './messaging.ts';
import type { SiteId } from './settings.ts';
import {
  isVaultFailure,
  MAX_VALUE_LENGTH,
  type VaultFailure,
} from './vault-protocol.ts';

/** Most rules a tab is given (the options page will page through more). */
export const MAX_POLICIES = 1000;

export interface PolicySaveRequest {
  list: PolicyList;
  type: EntityType;
  subtype: EntitySubtype | null;
  value: string;
  normalised: string;
  /** 'everywhere' or the sender's own site. */
  scope: PolicyScope;
  /** always_mask only. */
  standIn: string | null;
  /** Custom terms: case ignored (default) or exact. */
  match?: 'word' | 'case';
  /** The work profile (FB-1.3); absent or null: every profile. */
  profile?: string | null;
}

export type PolicyListResponse =
  { status: 'ok'; policies: ValuePolicy[]; failed: number } | VaultFailure;

export type PolicySaveResponse = { status: 'ok'; id: string } | VaultFailure;

export type PolicyRemoveResponse =
  { status: 'ok'; removed: boolean } | VaultFailure;

/**
 * Extension pages (popup, options) → service worker: how a profile switch
 * on `site` changes the protection of the user's rules. The answer holds
 * counts only, never values, so the popup never sees the rules.
 */
export interface PolicyCompareRequest {
  site: SiteId;
  from: string;
  to: string;
}

export type PolicyCompareResponse =
  { status: 'ok'; values: number; terms: number } | VaultFailure;

export interface PolicyProtocol {
  'policy.list': {
    request: Record<string, never>;
    response: PolicyListResponse;
  };
  'policy.save': { request: PolicySaveRequest; response: PolicySaveResponse };
  'policy.remove': { request: { id: string }; response: PolicyRemoveResponse };
  'policy.compare': {
    request: PolicyCompareRequest;
    response: PolicyCompareResponse;
  };
}

/** Service worker → tabs: the rules changed; ask again. */
export interface PolicyNotice {
  name: 'policy.changed';
}

type Fields = Record<string, unknown>;

function isObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null;
}

function isText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_VALUE_LENGTH
  );
}

function isPolicy(value: unknown): value is ValuePolicy {
  return (
    isObject(value) &&
    isText(value.id) &&
    (value.list === 'always_mask' || value.list === 'never_mask') &&
    isEntityType(value.type) &&
    (value.subtype === null || isEntitySubtype(value.subtype)) &&
    isText(value.value) &&
    typeof value.normalised === 'string' &&
    value.normalised.length <= MAX_VALUE_LENGTH &&
    isPolicyScope(value.scope) &&
    (value.profile === null || isText(value.profile)) &&
    (value.standIn === null || isText(value.standIn)) &&
    (value.match === 'word' || value.match === 'case') &&
    typeof value.createdAt === 'number'
  );
}

function isSaveRequest(value: unknown): value is PolicySaveRequest {
  return (
    isObject(value) &&
    (value.list === 'always_mask' || value.list === 'never_mask') &&
    isEntityType(value.type) &&
    (value.subtype === null || isEntitySubtype(value.subtype)) &&
    isText(value.value) &&
    typeof value.normalised === 'string' &&
    value.normalised.length <= MAX_VALUE_LENGTH &&
    isPolicyScope(value.scope) &&
    (value.match === undefined ||
      value.match === 'word' ||
      value.match === 'case') &&
    (value.profile === undefined ||
      value.profile === null ||
      (typeof value.profile === 'string' &&
        /^[a-z0-9-]{1,40}$/u.test(value.profile))) &&
    (value.standIn === null ||
      (value.list === 'always_mask' && isText(value.standIn)))
  );
}

function isEmptyRequest(value: unknown): value is Record<string, never> {
  return isObject(value) && Object.keys(value).length === 0;
}

export const POLICY_PROTOCOL: ProtocolSpec<PolicyProtocol> = {
  'policy.list': {
    request: isEmptyRequest,
    response: (value): value is PolicyListResponse =>
      isObject(value) &&
      (value.status === 'ok'
        ? Array.isArray(value.policies) &&
          value.policies.length <= MAX_POLICIES &&
          value.policies.every(isPolicy) &&
          typeof value.failed === 'number'
        : isVaultFailure(value)),
  },
  'policy.save': {
    request: isSaveRequest,
    response: (value): value is PolicySaveResponse =>
      isObject(value) &&
      (value.status === 'ok' ? isText(value.id) : isVaultFailure(value)),
  },
  'policy.remove': {
    request: (value): value is { id: string } =>
      isObject(value) && isText(value.id),
    response: (value): value is PolicyRemoveResponse =>
      isObject(value) &&
      (value.status === 'ok'
        ? typeof value.removed === 'boolean'
        : isVaultFailure(value)),
  },
  'policy.compare': {
    request: isCompareRequest,
    response: (value): value is PolicyCompareResponse =>
      isObject(value) &&
      (value.status === 'ok'
        ? isCount(value.values) && isCount(value.terms)
        : isVaultFailure(value)),
  },
};

const PROFILE_ID = /^[a-z0-9-]{1,40}$/u;

function isCompareRequest(value: unknown): value is PolicyCompareRequest {
  return (
    isObject(value) &&
    (value.site === 'chatgpt' ||
      value.site === 'claude' ||
      value.site === 'gemini') &&
    typeof value.from === 'string' &&
    PROFILE_ID.test(value.from) &&
    typeof value.to === 'string' &&
    PROFILE_ID.test(value.to)
  );
}

const isCount = (value: unknown): boolean =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

export function isPolicyNotice(value: unknown): value is PolicyNotice {
  return isObject(value) && value.name === 'policy.changed';
}
