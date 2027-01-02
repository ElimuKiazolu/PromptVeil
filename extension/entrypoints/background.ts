import {
  CLEANUP_ALARM,
  deleteEverything,
  ensureCleanupAlarm,
  runCleanup,
  type MaintenanceDeps,
} from '@/src/background/maintenance.ts';
import { startNerService } from '@/src/background/ner-service.ts';
import { registerPolicyHandlers } from '@/src/background/policy-host.ts';
import { registerConceptHandlers } from '@/src/background/concept-host.ts';
import { registerLogHandlers } from '@/src/background/log-host.ts';
import { isExtensionPage, VAULT_SITE_TABS } from '@/src/background/sites.ts';
import { migrateSettings, parseSettings } from '@/src/shared/settings-store.ts';
import { registerVaultHandlers } from '@/src/background/vault-host.ts';
import { notifyTabs } from '@/src/background/tab-notices.ts';
import { startBenchOffscreenHost } from '@/src/dev/bench/background.ts';
import { VaultError } from '@/src/core/vault/errors.ts';
import { tidyConcept, type NewConcept } from '@/src/core/concepts/types.ts';
import { createVaultService } from '@/src/core/vault/service.ts';
import { devlog } from '@/src/shared/devlog.ts';
import type { EntityType } from '@/src/shared/entities.ts';
import type { SiteId } from '@/src/shared/settings.ts';
import { redact } from '@/src/dev/live/redact.ts';
import {
  SITE_LABELS,
  SITE_ORIGINS,
  shippedSites,
} from '@/src/ui/pages/sites.ts';
import { registerDashboardHandler } from '@/src/background/dashboard-host.ts';
import { createMessenger, PROTOCOL } from '@/src/shared/messaging.ts';
import type { NerErrorCode } from '@/src/shared/ner-protocol.ts';

function reportFailure(error: unknown): void {
  devlog('vault.failed', {
    error,
    ...(error instanceof VaultError ? { vault: error.code } : {}),
  });
}

export default defineBackground(() => {
  // Benchmark builds only (modes from wxt.config.ts). The mode is a build-time
  // constant, so other builds drop this branch and the benchmark code.
  if (
    import.meta.env.MODE === 'bench' ||
    import.meta.env.MODE === 'bench-nocoi'
  ) {
    startBenchOffscreenHost();
  }

  // The service worker owns the vault database; content scripts never open it.
  const vault = createVaultService({ idb: indexedDB, crypto });
  const deps: MaintenanceDeps = {
    vault,
    storage: browser.storage.local,
    tabs: browser.tabs,
  };

  // Listeners are registered at the top level, so the events wake the worker.
  const messenger = createMessenger(PROTOCOL, browser.runtime);
  // Development builds: masking requests can be held (vaultStall below).
  let vaultHeld: { promise: Promise<void>; release: () => void } | null = null;
  registerVaultHandlers({
    messenger,
    vault,
    tabs: browser.tabs,
    ...(import.meta.env.DEV
      ? { hold: () => vaultHeld?.promise ?? Promise.resolve() }
      : {}),
  });

  // The user's per-value rules (Review panel; options page from P10).
  registerPolicyHandlers({
    messenger,
    vault,
    tabs: browser.tabs,
    origin: browser.runtime.getURL('/'),
    readSettings: async () =>
      parseSettings(await browser.storage.local.get(null)),
  });
  // The user's concepts (FB-1.4; options page).
  registerConceptHandlers({
    messenger,
    vault,
    tabs: browser.tabs,
    origin: browser.runtime.getURL('/'),
  });
  // The privacy log (P10.2).
  registerLogHandlers({
    messenger,
    vault,
    origin: browser.runtime.getURL('/'),
  });
  // The project website's dashboard (P16): read-only summaries for that
  // one page (externally_connectable in the manifest; sender checks there).
  registerDashboardHandler({
    onMessageExternal: browser.runtime.onMessageExternal,
    version: browser.runtime.getManifest().version,
    sites: () => shippedSites().map((id) => ({ id, name: SITE_LABELS[id] })),
    readSettings: async () =>
      parseSettings(await browser.storage.local.get(null)),
    listLogs: (filter) => vault.listLogs(filter),
    openOptions: () => browser.runtime.openOptionsPage(),
    failed: reportFailure,
  });
  // Delete-all from the options page (extension pages only).
  messenger.handle('admin.deleteAll', async (_request, sender) => {
    if (
      !isExtensionPage(sender, browser.runtime.getURL('/'), ['/options.html'])
    ) {
      return { status: 'error' };
    }
    try {
      const state = await deleteEverything(deps);
      return state.status === 'ready' ? { status: 'ok' } : { status: 'error' };
    } catch (error) {
      reportFailure(error);
      return { status: 'error' };
    }
  });
  // Stored settings brought to the current version (P10).
  migrateSettings(browser.storage.local).catch(reportFailure);

  // NER for the content scripts (offscreen document and model worker).
  // Development builds also serve their NER test page and can be told to
  // fail NER requests (promptveilDev.nerFail, browser checks).
  let forcedNerFailure: NerErrorCode | null = null;
  let nerThreads: number | null = null;
  const ner = startNerService(
    messenger,
    import.meta.env.DEV
      ? {
          extensionPages: ['ner-test.html'],
          forcedFailure: () => forcedNerFailure,
          threads: () => nerThreads,
        }
      : {},
  );

  const cleanUp = (): void => {
    runCleanup(deps).catch(reportFailure);
  };

  // "Mask with PromptVeil" on text selected in a chat site's composer (U9):
  // the tab masks its own selection (nothing is read here).
  const MASK_MENU = 'promptveil-mask-selection';
  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== MASK_MENU || tab?.id === undefined) return;
    void browser.tabs
      .sendMessage(
        tab.id,
        { promptveilMaskSelection: true },
        { frameId: info.frameId ?? 0 },
      )
      .catch(reportFailure);
  });

  // Keys are created on install; operations also create them lazily if missing.
  browser.runtime.onInstalled.addListener((details) => {
    // The onboarding page (S7) once, on a new install (not on updates).
    if (details.reason === 'install') {
      browser.tabs
        .create({ url: browser.runtime.getURL('/onboarding.html') })
        .catch(reportFailure);
    }
    // Made afresh on every install or update.
    browser.contextMenus.removeAll().then(() => {
      browser.contextMenus.create({
        id: MASK_MENU,
        title: 'Mask with PromptVeil',
        contexts: ['selection'],
        documentUrlPatterns: [...VAULT_SITE_TABS],
      });
    }, reportFailure);
    vault.ensureKeys().then((state) => {
      devlog(state.status === 'ready' ? 'vault.ready' : 'vault.keys-lost');
    }, reportFailure);
    ensureCleanupAlarm(browser.alarms).catch(reportFailure);
  });

  // Auto-delete at browser start and daily; alarms are not guaranteed to
  // survive a browser restart, so the start also schedules it again.
  browser.runtime.onStartup.addListener(() => {
    ensureCleanupAlarm(browser.alarms).catch(reportFailure);
    cleanUp();
  });
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === CLEANUP_ALARM) cleanUp();
  });

  // Development builds only: delete-all and cleanup from the service
  // worker's console (`await promptveilDev.deleteAll()`), until the options
  // page offers them. Production builds drop this block.
  if (import.meta.env.DEV) {
    Object.assign(globalThis, {
      promptveilDev: {
        deleteAll: () => deleteEverything(deps).then((state) => state.status),
        /**
         * The structure of a site's writing cards and its recent requests,
         * from every open tab of the site (src/content/capture.ts: no user
         * text). `copy(await promptveilDev.capture('claude'))` puts the JSON
         * on the clipboard for the site's snapshot notes.
         */
        capture: async (site: SiteId) => {
          const tabs = await browser.tabs.query({
            url: `${SITE_ORIGINS[site]}/*`,
          });
          const results: unknown[] = [];
          for (const tab of tabs) {
            if (tab.id === undefined) continue;
            results.push(
              await browser.tabs
                .sendMessage(tab.id, { promptveilAssist: { capture: true } })
                .catch((error: unknown) => ({
                  failed: error instanceof Error ? error.name : 'unknown',
                })),
            );
          }
          return redact(JSON.stringify(results, null, 1));
        },
        /**
         * Holds every vault prepare and commit until called with false
         * (browser checks of a stalled masking).
         */
        vaultStall: (on: boolean) => {
          if (on && vaultHeld === null) {
            let release = (): void => undefined;
            const promise = new Promise<void>((resolve) => {
              release = resolve;
            });
            vaultHeld = { promise, release };
          } else if (!on && vaultHeld !== null) {
            vaultHeld.release();
            vaultHeld = null;
          }
        },
        /**
         * Removes the user's rules for `value` (every rule with null) and
         * tells the tabs, until the options page offers it (browser checks).
         * Resolves with how many were removed.
         */
        removeRules: async (value: string | null) => {
          const { policies } = await vault.listPolicies();
          let removed = 0;
          for (const policy of policies) {
            if (value !== null && policy.value !== value) continue;
            if (await vault.removePolicy(policy.id)) removed += 1;
          }
          if (removed > 0) {
            await notifyTabs(browser.tabs, { name: 'policy.changed' });
          }
          return removed;
        },
        /**
         * Adds a rule for every site (browser checks; the options page
         * saves through policy.save) and tells the tabs.
         */
        addRule: async (rule: {
          list: 'always_mask' | 'never_mask';
          type: EntityType;
          value: string;
          normalised: string;
          match?: 'word' | 'case';
          profile?: string | null;
        }) => {
          const id = await vault.savePolicy({
            ...rule,
            subtype: null,
            scope: 'everywhere',
            profile: rule.profile ?? null,
            standIn: null,
            match: rule.match ?? 'word',
          });
          await notifyTabs(browser.tabs, { name: 'policy.changed' });
          return id;
        },
        /**
         * Adds a private topic (FB-1.4; browser checks, the options page
         * saves through concept.save) and tells the tabs. Resolves with its id.
         */
        addConcept: async (concept: NewConcept) => {
          const id = await vault.saveConcept(tidyConcept(concept));
          await notifyTabs(browser.tabs, { name: 'concept.changed' });
          return id;
        },
        /** Removes every private topic and tells the tabs; how many. */
        removeConcepts: async () => {
          const { concepts } = await vault.listConcepts();
          let removed = 0;
          for (const concept of concepts) {
            if (await vault.removeConcept(concept.id)) removed += 1;
          }
          if (removed > 0) {
            await notifyTabs(browser.tabs, { name: 'concept.changed' });
          }
          return removed;
        },
        /** Fails every NER request with `code` until called with null. */
        nerFail: (code: NerErrorCode | null) => {
          forcedNerFailure = code;
        },
        /**
         * Restarts NER with `threads` threads (null: the normal rule), for
         * the target-device measurements.
         */
        nerThreads: async (threads: number | null) => {
          nerThreads = threads;
          await ner.close();
        },
        /**
         * Gemini request discovery: sets the marker (6–40 letters and
         * digits) in every open Gemini tab, or turns it off with null.
         */
        discover: async (marker: string | null) => {
          const tabs = await browser.tabs.query({
            url: ['https://gemini.google.com/*'],
          });
          const sent = await Promise.allSettled(
            tabs.flatMap((tab) =>
              tab.id === undefined
                ? []
                : [
                    browser.tabs.sendMessage(tab.id, {
                      promptveilDiscover: marker,
                    }),
                  ],
            ),
          );
          return `${sent.filter((r) => r.status === 'fulfilled').length.toString()} of ${tabs.length.toString()} Gemini tabs`;
        },
        /**
         * Assisted live checks for a site that challenges automation:
         * opens the panel (live-check.html) for 'claude' or 'chatgpt'.
         */
        liveCheck: async (site: string) => {
          if (site !== 'claude' && site !== 'chatgpt') {
            return "liveCheck('claude') or liveCheck('chatgpt')";
          }
          // Resolved against the root: production builds have no such page,
          // so it is not in the typed list of pages.
          await browser.tabs.create({
            url: new URL(
              `live-check.html?site=${site}`,
              browser.runtime.getURL('/'),
            ).href,
          });
          return `assisted live checks for ${site}: panel opened`;
        },
        cleanUp: () =>
          runCleanup(deps).then((result) => ({
            conversations: result.conversations.length,
            mappings: result.mappings,
            logRows: result.logRows,
          })),
      },
    });
  }
});
