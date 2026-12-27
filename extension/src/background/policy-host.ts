/**
 * The service worker's handlers for the user's per-value rules (see
 * src/shared/policy-protocol.ts). The site always comes from the sender: a
 * tab reads and writes rules for every site and for its own site only, and
 * other tabs are told that the rules changed (no values).
 */
import { weakerRules, type ProfileRules } from '@/src/core/policy/compare.ts';
import { VaultError } from '@/src/core/vault/errors.ts';
import type { VaultService } from '@/src/core/vault/service.ts';
import { devlog } from '@/src/shared/devlog.ts';
import type { Messenger, Protocol } from '@/src/shared/messaging.ts';
import type { VaultFailure } from '@/src/shared/vault-protocol.ts';
import { MAX_POLICIES } from '@/src/shared/policy-protocol.ts';
import type { Settings } from '@/src/shared/settings.ts';
import { policyModeOf, profilePolicies } from '@/src/shared/settings-store.ts';
import { isExtensionPage, senderSite } from './sites.ts';
import { notifyTabs, type TabsLike } from './tab-notices.ts';

export interface PolicyHostDeps {
  messenger: Messenger<Protocol>;
  vault: VaultService;
  tabs: TabsLike;
  /** The extension's origin with a trailing slash (runtime.getURL('/')). */
  origin: string;
  /** The settings in force (profiles and their type policies). */
  readSettings: () => Promise<Settings>;
}

/** Extension pages that manage every rule (any scope). */
const MANAGERS = ['/options.html'];

/** Extension pages that may compare profiles (counts only, no values). */
const COMPARERS = ['/options.html', '/popup.html'];

const FORBIDDEN: VaultFailure = { status: 'error', code: 'forbidden' };

function failure(error: unknown): VaultFailure {
  if (!(error instanceof VaultError)) throw error;
  devlog('vault.failed', { error, vault: error.code });
  return error.code === 'keys-lost'
    ? { status: 'keys-lost' }
    : { status: 'error', code: error.code };
}

export function registerPolicyHandlers({
  messenger,
  vault,
  tabs,
  origin,
  readSettings,
}: PolicyHostDeps): () => void {
  const manager = (sender: Parameters<typeof senderSite>[0]): boolean =>
    isExtensionPage(sender, origin, MANAGERS);
  const changed = (tabId: number | undefined): void => {
    void notifyTabs(tabs, { name: 'policy.changed' }, tabId);
  };
  const removals = [
    messenger.handle('policy.list', async (_request, sender) => {
      const site = senderSite(sender);
      const all = manager(sender);
      if (site === null && !all) return FORBIDDEN;
      try {
        const loaded = await vault.listPolicies();
        if (loaded.failed > 0) {
          devlog('vault.load-failed', { count: loaded.failed });
        }
        const policies = loaded.policies
          .filter(
            (policy) =>
              all || policy.scope === 'everywhere' || policy.scope === site,
          )
          .slice(0, MAX_POLICIES);
        return { status: 'ok', policies, failed: loaded.failed };
      } catch (error) {
        return failure(error);
      }
    }),
    messenger.handle('policy.save', async (request, sender) => {
      const site = senderSite(sender);
      if (
        !manager(sender) &&
        (site === null ||
          (request.scope !== 'everywhere' && request.scope !== site))
      ) {
        return FORBIDDEN;
      }
      try {
        const id = await vault.savePolicy({
          ...request,
          match: request.match ?? 'word',
          profile: request.profile ?? null,
        });
        devlog('policy.saved');
        changed(sender.tab?.id);
        return { status: 'ok', id };
      } catch (error) {
        return failure(error);
      }
    }),
    messenger.handle('policy.remove', async (request, sender) => {
      const site = senderSite(sender);
      const all = manager(sender);
      if (site === null && !all) return FORBIDDEN;
      try {
        const own = (await vault.listPolicies()).policies.find(
          (policy) => policy.id === request.id,
        );
        if (
          own === undefined ||
          (!all && own.scope !== 'everywhere' && own.scope !== site)
        ) {
          return { status: 'ok', removed: false };
        }
        const removed = await vault.removePolicy(request.id);
        if (removed) changed(sender.tab?.id);
        return { status: 'ok', removed };
      } catch (error) {
        return failure(error);
      }
    }),
    messenger.handle('policy.compare', async (request, sender) => {
      if (!isExtensionPage(sender, origin, COMPARERS)) return FORBIDDEN;
      try {
        const [loaded, settings] = await Promise.all([
          vault.listPolicies(),
          readSettings(),
        ]);
        const rules = (profile: string): ProfileRules => {
          const typePolicies = profilePolicies(settings, profile);
          return {
            id: profile,
            modeOf: (type, subtype) =>
              policyModeOf({ typePolicies }, type, subtype),
          };
        };
        const weaker = weakerRules(
          loaded.policies,
          request.site,
          rules(request.from),
          rules(request.to),
        );
        return { status: 'ok', ...weaker };
      } catch (error) {
        return failure(error);
      }
    }),
  ];
  return () => {
    for (const remove of removals) remove();
  };
}
