/**
 * The user's rules for single values (FB-1 per-value lists, FB-3 own
 * stand-ins), as the extension holds them in memory once decrypted. They
 * are stored in the vault's custom-terms store, encrypted like every real
 * value; the page never sees them (the request net gets keyed hashes only).
 *
 * One record per value, list and scope:
 * - `always_mask`: the value is masked wherever it appears, also where the
 *   detector would leave it (a "possible" item, a kept public name, a name
 *   the model missed). With `standIn` set, that stand-in is used (FB-3).
 * - `never_mask`: the value goes out as written and the request net lets
 *   it through.
 *
 * P10 builds the options page's lists on the same records; FB-1's per-type
 * modes are settings next to them, and work profiles fill `profile`.
 */
import type { EntitySubtype, EntityType } from '../../shared/entities.ts';
import type { SiteId } from '../../shared/settings.ts';

export type PolicyList = 'always_mask' | 'never_mask';

export type PolicyMatch = 'word' | 'case';

/** Where a rule applies: every site, or one. */
export type PolicyScope = 'everywhere' | SiteId;

export const POLICY_SCOPES: readonly PolicyScope[] = [
  'everywhere',
  'chatgpt',
  'claude',
  'gemini',
];

export function isPolicyScope(value: unknown): value is PolicyScope {
  return (POLICY_SCOPES as readonly unknown[]).includes(value);
}

export interface ValuePolicy {
  readonly id: string;
  readonly list: PolicyList;
  readonly type: EntityType;
  readonly subtype: EntitySubtype | null;
  /** The value as the user had it. */
  readonly value: string;
  /** Its vault normal form (how it is matched). */
  readonly normalised: string;
  readonly scope: PolicyScope;
  /** FB-1.3 work profile it belongs to; null: every profile. */
  readonly profile: string | null;
  /** always_mask: the user's own stand-in, or null for a generated one. */
  readonly standIn: string | null;
  /**
   * How a custom term is found (F6): whole words, case ignored ('word') or
   * exactly as written ('case'). Values from the Review panel use 'word'.
   */
  readonly match: PolicyMatch;
  readonly createdAt: number;
}

/** What a new rule says; the vault gives it its id and time. */
export type NewValuePolicy = Omit<ValuePolicy, 'id' | 'createdAt'>;

/** A value's identity for rules: its type and normal form. */
export function policyKey(type: EntityType, normalised: string): string {
  return `${type}\u0000${normalised}`;
}

/**
 * The rules that apply on one site (default profile): a site's own rule for
 * a value wins over an "everywhere" one.
 */
export class PolicyIndex {
  private readonly byKey = new Map<string, ValuePolicy>();

  /**
   * `profile`: the site's active work profile (FB-1.3); rules of every
   * profile (null) and of that one apply.
   */
  constructor(
    policies: readonly ValuePolicy[],
    site: SiteId,
    profile: string | null = null,
  ) {
    for (const policy of policies) {
      if (policy.profile !== null && policy.profile !== profile) continue;
      if (policy.scope !== 'everywhere' && policy.scope !== site) continue;
      const key = policyKey(policy.type, policy.normalised);
      const earlier = this.byKey.get(key);
      // The profile's own rule, then the site's, win over broader ones.
      const rank = (rule: ValuePolicy): number =>
        (rule.profile !== null ? 2 : 0) + (rule.scope !== 'everywhere' ? 1 : 0);
      if (earlier === undefined || rank(policy) >= rank(earlier)) {
        this.byKey.set(key, policy);
      }
    }
  }

  find(type: EntityType, normalised: string): ValuePolicy | undefined {
    return this.byKey.get(policyKey(type, normalised));
  }

  /** Every rule in force, one per value. */
  all(): ValuePolicy[] {
    return [...this.byKey.values()];
  }

  /** Values masked wherever they appear. */
  always(): ValuePolicy[] {
    return this.all().filter((policy) => policy.list === 'always_mask');
  }

  /** Custom terms (type CUSTOM, or matched in exact case): found as words. */
  terms(list: ValuePolicy['list']): ValuePolicy[] {
    return this.all().filter(
      (policy) =>
        policy.list === list &&
        (policy.type === 'CUSTOM' || policy.match === 'case'),
    );
  }

  /** Values that go out as written. */
  never(): ValuePolicy[] {
    return this.all().filter((policy) => policy.list === 'never_mask');
  }

  get size(): number {
    return this.byKey.size;
  }
}

export const NO_POLICIES = new PolicyIndex([], 'chatgpt');
