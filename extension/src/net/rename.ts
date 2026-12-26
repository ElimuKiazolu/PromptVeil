/**
 * Chat renames the net may rewrite (owner, P8.4): a request the site's
 * rules pin exactly (method, URL, and a JSON body of an exact shape with
 * the conversation's ID in the path or the body). Only such a request is
 * rewritten, and only when re-serialising the parsed body gives back the
 * text sent, so the rewritten body differs from the site's in the title
 * alone. Anything else is not a rename here and is checked (and blocked)
 * like any other write.
 */
import type { SiteNetRules } from '@/src/adapters/types.ts';
import type { DescribedRequest } from './request.ts';

export interface RenameRequest {
  /** The renamed conversation's ID as the site writes it. */
  readonly conversation: string;
  /** The new title as sent. */
  readonly title: string;
  /** The body with another title (re-serialised like the one sent). */
  readonly withTitle: (title: string) => unknown;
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
  const [text = ''] = body.texts;
  for (const rename of rules.renames) {
    if (rename.method !== method) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
    const shape = rename.read(url, parsed);
    if (
      shape === null ||
      !CONVERSATION_ID.test(shape.conversation) ||
      shape.title.length > MAX_RENAME_LENGTH ||
      JSON.stringify(parsed) !== text ||
      // The body rebuilt with the same title must be the body sent, so a
      // rewrite changes the title alone.
      JSON.stringify(shape.withTitle(shape.title)) !== text
    ) {
      continue;
    }
    return {
      conversation: shape.conversation,
      title: shape.title,
      withTitle: (title) => shape.withTitle(title),
    };
  }
  return null;
}

/** The rename's body with `title` in place of the one sent. */
export function renamedBody(rename: RenameRequest, title: string): string {
  return JSON.stringify(rename.withTitle(title));
}
