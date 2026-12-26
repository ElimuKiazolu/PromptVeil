/**
 * Signs that a site will not serve this run (owner: report it, never work
 * around it): a sign-in page, a challenge ("verify you're human",
 * captchas) or a usage limit.
 */

export type StopReason = 'sign-in' | 'challenge' | 'usage-limit';

/** Sign-in hosts: accounts.*, auth.*, auth0.*, login.* (any provider). */
const SIGN_IN_HOST = /^(?:accounts|auth0?|login)\./i;

const SIGN_IN_PATHS = /^\/(?:login|signin|sign-in|auth\/login|log-in)(?:\/|$)/i;

const CHALLENGE = [
  /verify (?:that )?you(?:'|’)?re (?:a )?human/i,
  /verify you are human/i,
  /are you a robot/i,
  /i(?:'|’)m not a robot/i,
  /unusual traffic from your computer/i,
  /complete the security check/i,
  /checking (?:if the site connection is secure|your browser)/i,
  // Cloudflare's interstitial (claude.ai, 26 Dec 2026).
  /performing security verification/i,
  /verifies you are not a bot/i,
];

const LIMIT = [
  /you(?:'|’)ve (?:hit|reached) (?:your|the) (?:\w+ )?(?:usage |message )?limit/i,
  /usage limit (?:reached|exceeded)/i,
  /out of (?:free )?messages/i,
  /message limit reached/i,
  /too many requests/i,
  /you(?:'|’)ve reached your limit/i,
];

/** Why a page stops the site's run, or null. */
export function stopReason(url: string, text: string): StopReason | null {
  const parsed = URL.canParse(url) ? new URL(url) : null;
  if (
    parsed !== null &&
    (SIGN_IN_HOST.test(parsed.hostname) || SIGN_IN_PATHS.test(parsed.pathname))
  ) {
    return 'sign-in';
  }
  if (CHALLENGE.some((pattern) => pattern.test(text))) return 'challenge';
  if (LIMIT.some((pattern) => pattern.test(text))) return 'usage-limit';
  return null;
}

/** Thrown to stop a site's run; the report says why. */
export class SiteStopped extends Error {
  readonly reason: StopReason;

  constructor(reason: StopReason) {
    super(`site stopped: ${reason}`);
    this.name = 'SiteStopped';
    this.reason = reason;
  }
}
