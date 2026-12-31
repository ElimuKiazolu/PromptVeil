/**
 * What a settled reply restored, for the privacy log: the distinct values
 * of each type. A value written several times, or in several ways (a card
 * and its last four digits, a phone in another layout), counts once, under
 * the stand-in as issued; a part of a person's name counts as a name.
 */
import type { Replacement } from '@/src/core/restore/index.ts';
import type { EntityType } from '@/src/shared/entities.ts';

export interface RestoredGroup {
  readonly type: EntityType;
  /** The distinct stand-ins, as issued, in the order first seen. */
  readonly standIns: readonly string[];
}

export function restoredGroups(found: readonly Replacement[]): RestoredGroup[] {
  const groups = new Map<EntityType, Map<string, string>>();
  for (const restored of found) {
    const type = restored.entity ?? 'CUSTOM';
    const standIn = restored.issued ?? restored.standIn;
    const seen = groups.get(type) ?? new Map<string, string>();
    const key = standIn.toLowerCase();
    if (!seen.has(key)) seen.set(key, standIn);
    groups.set(type, seen);
  }
  return [...groups].map(([type, seen]) => ({
    type,
    standIns: [...seen.values()],
  }));
}
