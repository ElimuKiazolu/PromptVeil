/**
 * The real values this page has held, in any of its chats (memory only):
 * loaded from the vault or masked here. Values masked in one chat are
 * masked again in the page's later chats (carry-over, see
 * core/detect/carried.ts), because the request safety net remembers them
 * for the whole page.
 *
 * Forgotten when the page is hidden, when the vault drops values (deleted
 * chats, delete-all) and on dispose. The net keeps the forms it learned
 * until the page reloads, so after a drop a send that carries such a value
 * is still stopped (fail closed).
 */
import { carriedKey, type CarriedValue } from '../core/detect/carried.ts';
import type { HeldValue } from './vault-session.ts';

export interface CarryOver {
  add(value: HeldValue): void;
  /** Each held value once, with its match key computed when it was added. */
  values(): readonly CarriedValue[];
  clear(): void;
}

export function createCarryOver(): CarryOver {
  const held = new Map<string, CarriedValue>();
  let list: readonly CarriedValue[] = [];
  return {
    add(value) {
      const key = carriedKey(value.real);
      const id = JSON.stringify([value.type, value.subtype, key]);
      if (held.has(id)) return;
      held.set(id, { ...value, key });
      list = [...held.values()];
    },
    values: () => list,
    clear() {
      held.clear();
      list = [];
    },
  };
}
