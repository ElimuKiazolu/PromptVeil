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

export function applyPolicies(
  detections: readonly Detection[],
  index: PolicyIndex,
  normalise: (detection: Detection) => string,
): AppliedPolicies {
  if (index.size === 0) return { detections: [...detections], released: 0 };
  const out: Detection[] = [];
  let released = 0;
  for (const detection of detections) {
    const policy = index.find(detection.type, normalise(detection));
    if (policy?.list === 'never_mask') {
      released += 1;
      continue;
    }
    out.push(policy?.list === 'always_mask' ? confirmed(detection) : detection);
  }
  return { detections: out, released };
}

/**
 * Always-mask values as held values for the carry-over finder: found in
 * any chat, written as the user had them (single words as written or in
 * capitals, the finder's guard for values of the chat shown).
 */
export function alwaysValues(index: PolicyIndex): CarriedValue[] {
  return index.always().map((policy: ValuePolicy) => ({
    type: policy.type,
    subtype: policy.subtype,
    country: null,
    real: policy.value,
    here: true,
  }));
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
