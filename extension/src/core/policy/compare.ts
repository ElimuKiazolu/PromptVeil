/**
 * How a switch between two work profiles (FB-1.3) changes the protection
 * of the values the user has rules for: a value always masked in the
 * current profile but only detected (or not at all) in the new one, a
 * value or custom term the new profile sends as written (never-mask), or
 * a value an 'only' type no longer lists. Per-type modes are compared by
 * `weakerTypes` (settings-store); values of a type that is already weaker
 * there are not counted again here.
 *
 * Protection levels per value: 2 masked wherever it appears (always-mask
 * rule), 1 masked when detected (no rule, type 'all' or 'except'), 0 sent
 * as written (never-mask rule, type 'off', or an 'only' type without the
 * value on its list).
 */
import type { EntitySubtype, EntityType } from '../../shared/entities.ts';
import type { SiteId, TypePolicyMode } from '../../shared/settings.ts';
import { PolicyIndex, policyKey, type ValuePolicy } from './types.ts';

export type ModeOf = (
  type: EntityType,
  subtype: EntitySubtype | null,
) => TypePolicyMode;

export interface ProfileRules {
  readonly id: string;
  readonly modeOf: ModeOf;
}

export interface WeakerRules {
  /** Values (not custom terms) the new profile protects less. */
  readonly values: number;
  /** Custom terms the new profile protects less. */
  readonly terms: number;
}

const STRENGTH: Readonly<Record<TypePolicyMode, number>> = {
  all: 2,
  except: 2,
  only: 1,
  off: 0,
};

function level(
  policy: ValuePolicy | undefined,
  mode: TypePolicyMode,
): 0 | 1 | 2 {
  if (mode === 'off') return 0;
  if (policy?.list === 'never_mask') return 0;
  if (policy?.list === 'always_mask') return 2;
  return mode === 'only' ? 0 : 1;
}

const isTerm = (policy: ValuePolicy): boolean =>
  policy.type === 'CUSTOM' || policy.match === 'case';

/** The values and terms on `site` that `to` protects less than `from`. */
export function weakerRules(
  policies: readonly ValuePolicy[],
  site: SiteId,
  from: ProfileRules,
  to: ProfileRules,
): WeakerRules {
  const before = new PolicyIndex(policies, site, from.id);
  const after = new PolicyIndex(policies, site, to.id);
  const seen = new Set<string>();
  let values = 0;
  let terms = 0;
  for (const rule of [...before.all(), ...after.all()]) {
    const key = policyKey(rule.type, rule.normalised);
    if (seen.has(key)) continue;
    seen.add(key);
    const modeBefore = from.modeOf(rule.type, rule.subtype);
    const modeAfter = to.modeOf(rule.type, rule.subtype);
    // A weaker type is named on its own.
    if (STRENGTH[modeAfter] < STRENGTH[modeBefore]) continue;
    const a = before.find(rule.type, rule.normalised);
    const b = after.find(rule.type, rule.normalised);
    if (level(b, modeAfter) >= level(a, modeBefore)) continue;
    if (isTerm(a ?? b ?? rule)) terms += 1;
    else values += 1;
  }
  return { values, terms };
}
