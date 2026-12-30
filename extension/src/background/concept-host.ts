/**
 * The service worker's handlers for the user's concepts (FB-1.4; see
 * src/shared/concept-protocol.ts). Only the options page saves or removes
 * them; a site's tab reads them (it matches its own prompts). Other tabs
 * are told that they changed (no content).
 */
import {
  conceptProblems,
  MAX_CONCEPTS,
  tidyConcept,
} from '@/src/core/concepts/types.ts';
import { VaultError } from '@/src/core/vault/errors.ts';
import type { VaultService } from '@/src/core/vault/service.ts';
import { devlog } from '@/src/shared/devlog.ts';
import type { Messenger, Protocol } from '@/src/shared/messaging.ts';
import type { VaultFailure } from '@/src/shared/vault-protocol.ts';
import { isExtensionPage, senderSite } from './sites.ts';
import { notifyTabs, type TabsLike } from './tab-notices.ts';

export interface ConceptHostDeps {
  messenger: Messenger<Protocol>;
  vault: VaultService;
  tabs: TabsLike;
  /** The extension's origin with a trailing slash (runtime.getURL('/')). */
  origin: string;
}

const MANAGERS = ['/options.html'];
const FORBIDDEN: VaultFailure = { status: 'error', code: 'forbidden' };
const INVALID: VaultFailure = { status: 'error', code: 'invalid' };

function failure(error: unknown): VaultFailure {
  if (!(error instanceof VaultError)) throw error;
  devlog('vault.failed', { error, vault: error.code });
  return error.code === 'keys-lost'
    ? { status: 'keys-lost' }
    : { status: 'error', code: error.code };
}

export function registerConceptHandlers({
  messenger,
  vault,
  tabs,
  origin,
}: ConceptHostDeps): () => void {
  const manager = (sender: Parameters<typeof senderSite>[0]): boolean =>
    isExtensionPage(sender, origin, MANAGERS);
  const changed = (): void => {
    void notifyTabs(tabs, { name: 'concept.changed' });
  };
  const removals = [
    messenger.handle('concept.list', async (_request, sender) => {
      if (senderSite(sender) === null && !manager(sender)) return FORBIDDEN;
      try {
        const loaded = await vault.listConcepts();
        if (loaded.failed > 0) {
          devlog('vault.load-failed', { count: loaded.failed });
        }
        return {
          status: 'ok',
          concepts: loaded.concepts.slice(0, MAX_CONCEPTS),
          failed: loaded.failed,
        };
      } catch (error) {
        return failure(error);
      }
    }),
    messenger.handle('concept.save', async (request, sender) => {
      if (!manager(sender)) return FORBIDDEN;
      const concept = tidyConcept(request.concept);
      if (conceptProblems(concept).length > 0) return INVALID;
      try {
        if (request.id === undefined) {
          const loaded = await vault.listConcepts();
          if (loaded.concepts.length >= MAX_CONCEPTS) return INVALID;
        }
        const id = await vault.saveConcept(concept, request.id);
        changed();
        return { status: 'ok', id };
      } catch (error) {
        return failure(error);
      }
    }),
    messenger.handle('concept.remove', async (request, sender) => {
      if (!manager(sender)) return FORBIDDEN;
      try {
        const removed = await vault.removeConcept(request.id);
        if (removed) changed();
        return { status: 'ok', removed };
      } catch (error) {
        return failure(error);
      }
    }),
  ];
  return () => {
    for (const remove of removals) remove();
  };
}
