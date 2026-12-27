/**
 * The user's per-value rules applied to a text's detections, before the
 * pipeline (or a write or message check) decides what to mask: a
 * never-mask value is dropped, an always-mask value is confirmed whatever
 * the detector thought of it (possible, kept as a public name).
 *
 * Occurrences the detector did not find at all are added by the carry-over
 * finder (src/core/detect/carried.ts) from `alwaysValues`, so the same
 * whole-word rules apply.
 */
import type { CarriedValue } from '../detect/carried.ts';
import type { Detection } from '../../shared/entities.ts';
import type { TypePolicyMode } from '../../shared/settings.ts';
import type { PolicyIndex, ValuePolicy } from './types.ts';

export interface AppliedPolicies {
  readonly detections: Detection[];
  /** Detections dropped by a never-mask rule. */
  readonly released: number;
}

/** The detection with the rule's decision: confirmed, not kept. */
function confirmed(detection: Detection): Detection {
  const out: Detection = { ...detection, status: 'confirmed' };
  delete out.kept;
  return out;
}

/**
 * The user's rules applied to detections. `modeOf` gives each value's
 * type policy (FB-1): 'off' drops every value of the type (also those on
 * the always list), 'only' keeps only values on the always-mask list,
 * 'all' and 'except' keep everything but the never-mask list. Dropped
 * values are as if not found: not masked, not blocked, no notice.
 */
export function applyPolicies(
  detections: readonly Detection[],
  index: PolicyIndex,
  normalise: (detection: Detection) => string,
  modeOf: (detection: Detection) => TypePolicyMode = () => 'all',
): AppliedPolicies {
  const out: Detection[] = [];
  let released = 0;
  for (const detection of detections) {
    const mode = modeOf(detection);
    if (mode === 'off') {
      released += 1;
      continue;
    }
    const policy =
      index.size === 0
        ? undefined
        : index.find(detection.type, normalise(detection));
    if (
      policy?.list === 'never_mask' ||
      (mode === 'only' && policy?.list !== 'always_mask')
    ) {
      released += 1;
      continue;
    }
    out.push(policy?.list === 'always_mask' ? confirmed(detection) : detection);
  }
  return { detections: out, released };
}

/**
 * True when the policies let a value go out as written: its type is off,
 * it is not on the list of an 'only' type, or it is on the never list.
 */
export function isLetThrough(
  type: Detection['type'],
  normalised: string,
  mode: TypePolicyMode,
  index: PolicyIndex,
): boolean {
  if (mode === 'off') return true;
  const list = index.find(type, normalised)?.list;
  return list === 'never_mask' || (mode === 'only' && list !== 'always_mask');
}

/**
 * Always-mask values as held values for the carry-over finder: found in
 * any chat, written as the user had them (single words as written or in
 * capitals, the finder's guard for values of the chat shown).
 */
export function alwaysValues(index: PolicyIndex): CarriedValue[] {
  return (
    index
      .always()
      // Custom terms have their own matcher (terms.ts).
      .filter((policy) => policy.type !== 'CUSTOM' && policy.match !== 'case')
      .map((policy: ValuePolicy) => ({
        type: policy.type,
        subtype: policy.subtype,
        country: null,
        real: policy.value,
        here: true,
      }))
  );
}

/** True when the detection is a value of the user's always-mask list. */
export function isAlwaysMasked(
  detection: Detection,
  index: PolicyIndex,
  normalise: (detection: Detection) => string,
): boolean {
  return (
    index.find(detection.type, normalise(detection))?.list === 'always_mask'
  );
}
