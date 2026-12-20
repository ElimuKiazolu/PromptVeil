/**
 * Chat renames the net may rewrite (owner, P8.4): a request the site's
 * rules pin exactly (method, path with the conversation's ID, a JSON body
 * that is one object with one string field). Only such a request is
 * rewritten, and only when re-serialising the parsed body gives back the
 * text sent, so the rewritten body differs from the site's in the title
 * alone. Anything else is not a rename here and is checked (and blocked)
 * like any other write.
 */
import type { SiteNetRules } from '@/src/adapters/types.ts';
import type { DescribedRequest } from './request.ts';

export interface RenameRequest {
  /** The body's only key. */
  readonly field: string;
  /** The renamed conversation's ID as the site writes it. */
  readonly conversation: string;
  /** The new title as sent. */
  readonly title: string;
}

/** IDs the vault can name (every site's format fits). */
const CONVERSATION_ID = /^[A-Za-z0-9-]{1,128}$/;

/** Longest title rewritten; a longer one is checked as a plain write. */
export const MAX_RENAME_LENGTH = 1_000;

export function renameRequest(
  request: DescribedRequest,
  rules: SiteNetRules,
): RenameRequest | null {
  const { url, method, body } = request;
  if (url === null || rules.renames === undefined) return null;
  if (
    body.texts.length !== 1 ||
    body.form ||
    body.encoding !== null ||
    body.skipped !== null
  ) {
    return null;
  }
  for (const rename of rules.renames) {
    if (rename.method !== method) continue;
    const conversation = rename.conversationId(url);
    if (conversation === null || !CONVERSATION_ID.test(conversation)) continue;
    const [text = ''] = body.texts;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return null;
    }
    const keys = Object.keys(parsed);
    const title: unknown = Reflect.get(parsed, rename.field);
    if (
      keys.length !== 1 ||
      keys[0] !== rename.field ||
      typeof title !== 'string' ||
      title.length > MAX_RENAME_LENGTH ||
      JSON.stringify(parsed) !== text
    ) {
      return null;
    }
    return { field: rename.field, conversation, title };
  }
  return null;
}

/** The rename's body with `title` in place of the one sent. */
export function renamedBody(rename: RenameRequest, title: string): string {
  return JSON.stringify({ [rename.field]: title });
}
