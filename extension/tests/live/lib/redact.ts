/**
 * Redaction before anything of a live run is written (report, logs): the
 * page's own credentials and tokens never reach a file. Dev-log lines carry
 * no values by design; this is the second line of defence.
 */

/** Domains of the run's fictional addresses (RFC 2606) and stand-ins. */
const FICTIONAL_DOMAINS = /@(?:example\.(?:com|org|net))\b/i;

const RULES: readonly [RegExp, string][] = [
  // Authorization header values (Gemini's form field, any Bearer token).
  [/\b(SAPISID\w*HASH)\s+\S+/g, '$1 <redacted>'],
  [/\b(Authorization)\s*[:=]\s*[^\n&"]+/gi, '$1: <redacted>'],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/g, '$1 <redacted>'],
  [/\b((?:set-)?cookie)\s*[:=]\s*[^\n"]+/gi, '$1: <redacted>'],
  // Gemini's anti-abuse fields.
  [/("?botguard\w*"?\s*[:=]\s*)"[^"]*"/gi, '$1"<redacted>"'],
];

/** Long token-shaped runs: letters and digits mixed, 24 characters or more. */
const TOKEN =
  /(?<![\w-])(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}(?![\w-])/g;

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;

/** `text` with credentials, tokens and non-fictional addresses removed. */
export function redact(text: string): string {
  let out = text;
  for (const [pattern, replacement] of RULES) {
    out = out.replace(pattern, replacement);
  }
  out = out.replace(EMAIL, (address) =>
    FICTIONAL_DOMAINS.test(address) ? address : '<email>',
  );
  return out.replace(TOKEN, '<token>');
}
