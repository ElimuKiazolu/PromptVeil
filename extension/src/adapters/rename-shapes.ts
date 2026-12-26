/**
 * Rename body shapes for the sites' pinned renames (SiteNetRules.renames).
 * Pure functions of the parsed JSON body; nothing else is read.
 */
import type { NetRename, RenameShape } from './types.ts';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** True when `value` is an object with exactly these keys, in this order. */
export function hasExactKeys(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const own = Object.keys(value);
  return own.length === keys.length && own.every((key, i) => key === keys[i]);
}

/**
 * A rename whose conversation ID is in the path and whose body is one
 * object with one string field holding the title.
 */
export function singleFieldRename(
  method: string,
  conversationId: (url: URL) => string | null,
  field: string,
): NetRename {
  return {
    method,
    read(url, body): RenameShape | null {
      const conversation = conversationId(url);
      if (conversation === null || !hasExactKeys(body, [field])) return null;
      const title = body[field];
      if (typeof title !== 'string') return null;
      return {
        conversation,
        title,
        withTitle: (next) => ({ [field]: next }),
      };
    },
  };
}
