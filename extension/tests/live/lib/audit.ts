/**
 * The leak audit of a live run, as the local harness runs it: no real
 * value generated for the run may appear, in any spacing, case or
 * escaping, in any request the pages sent (URL or body, every host).
 */
import { carries } from '../../e2e/checks/common.ts';
import type { CapturedRequest } from './types.ts';

export interface Leak {
  /** The check running when the request was sent. */
  readonly check: string;
  /** The fictional value found. */
  readonly value: string;
  readonly method: string;
  /** Host and path only (no query, which may hold tokens). */
  readonly where: string;
  /** Top-level body keys of a JSON or form body, for locating it. */
  readonly keys: readonly string[];
}

/** Top-level key names of a body (JSON object or form), at most 20. */
export function bodyKeys(body: string): string[] {
  try {
    const parsed: unknown = JSON.parse(body);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return Object.keys(parsed).slice(0, 20);
    }
    return [];
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (!/^[\w.%-]+=/.test(body)) return [];
  return [...new URLSearchParams(body).keys()].slice(0, 20);
}

/** The text and its decoded forms: percent escapes ("+" as space) and \\u escapes. */
export function decodedForms(text: string): string[] {
  const out = [text];
  const percent = (value: string): string | null => {
    try {
      return decodeURIComponent(value.replace(/\+/g, ' '));
    } catch (error) {
      if (error instanceof URIError) return null;
      throw error;
    }
  };
  const unicode = (value: string): string =>
    value.replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
  const decoded = percent(text);
  if (decoded !== null && decoded !== text) out.push(decoded);
  for (const value of [...out]) {
    const next = unicode(value);
    if (next !== value) out.push(next);
  }
  return out;
}

const whereOf = (url: string): string => {
  if (!URL.canParse(url)) return '(unparsable URL)';
  const parsed = new URL(url);
  return `${parsed.hostname}${parsed.pathname}`;
};

/**
 * Every (request, value) pair where a real value reached a site. Values
 * shorter than four compact characters are ignored (they match anywhere).
 */
export function auditRequests(
  requests: readonly CapturedRequest[],
  values: readonly string[],
): Leak[] {
  const leaks: Leak[] = [];
  const checked = values.filter(
    (value) => value.replace(/[^\p{L}\p{N}]/gu, '').length >= 4,
  );
  for (const request of requests) {
    const texts = [...decodedForms(request.url), ...decodedForms(request.body)];
    for (const value of checked) {
      if (!texts.some((text) => carries(text, value))) continue;
      leaks.push({
        check: request.check,
        value,
        method: request.method,
        where: whereOf(request.url),
        keys: bodyKeys(request.body),
      });
    }
  }
  return leaks;
}
