/**
 * Stand-ins from other chats (owner-approved plan, P8.3 fix): the AI's
 * memory (claude.ai, ChatGPT) repeats stand-ins of earlier chats in a new
 * one, where this conversation has no mapping for them. Each settled reply
 * is searched for stand-in shapes the tab does not know
 * (core/restore/candidates.ts); the vault looks them up in the site's
 * other conversations and the session restores a match here, only when
 * exactly one real value matches. Texts that found nothing are not asked
 * for again while the page lives.
 */
import {
  candidateKey,
  standInCandidates,
} from '@/src/core/restore/candidates.ts';
import { devlog } from '@/src/shared/devlog.ts';
import { MAX_LOOKUP_TEXTS } from '@/src/shared/vault-protocol.ts';
import type { VaultSession } from './vault-session.ts';

/** Remembered misses before the set starts over (memory bound). */
const MAX_MISSES = 5_000;

export function createCrossChatRestore(
  session: Pick<VaultSession, 'lookupForeign' | 'knownStandInKeys'>,
): (text: string) => void {
  const missed = new Set<string>();
  return (text) => {
    const known = session.knownStandInKeys();
    const texts = standInCandidates(
      text,
      (key) => known.has(key) || missed.has(key),
      MAX_LOOKUP_TEXTS,
    );
    if (texts.length === 0) return;
    if (missed.size + texts.length > MAX_MISSES) missed.clear();
    // A match becomes a known stand-in; anything else is not asked again.
    for (const candidate of texts) missed.add(candidateKey(candidate));
    session.lookupForeign(texts).then(
      ({ matched, ambiguous }) => {
        if (matched > 0 || ambiguous > 0) {
          devlog('restore.cross', { count: matched, ambiguous });
        }
      },
      (error: unknown) => {
        // Restoring only: a failed lookup leaves the stand-ins on screen.
        devlog('session.failed', { error });
      },
    );
  };
}
