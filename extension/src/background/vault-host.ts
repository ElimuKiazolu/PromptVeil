/**
 * The service worker's vault requests (see src/shared/vault-protocol.ts).
 *
 * Every conversation ID must belong to the site of the sending tab, so a
 * content script on one site can never read or write another site's
 * mappings. Replies carry real values only to the tab that asked; other
 * tabs get notices without values.
 */
import { toBase64 } from '@/src/core/vault/encoding.ts';
import { VaultError } from '@/src/core/vault/errors.ts';
import type { VaultService } from '@/src/core/vault/service.ts';
import { parseConversationId } from '@/src/shared/conversation-id.ts';
import { devlog } from '@/src/shared/devlog.ts';
import type {
  MessageSenderLike,
  Messenger,
  Protocol,
} from '@/src/shared/messaging.ts';
import type {
  LookupResult,
  PreparedItem,
  VaultFailure,
} from '@/src/shared/vault-protocol.ts';
import type { PreparedValue } from '@/src/core/vault/mask.ts';
import { senderSite } from './sites.ts';
import { notifyTabs, type TabsLike } from './tab-notices.ts';

export interface VaultHostDeps {
  messenger: Messenger<Protocol>;
  vault: VaultService;
  tabs: TabsLike;
  /**
   * Development builds: resolves when masking requests (prepare, commit)
   * may go on, so a check can stall the vault (promptveilDev.vaultStall).
   */
  hold?: () => Promise<void>;
}

const FORBIDDEN: VaultFailure = { status: 'error', code: 'forbidden' };

/** The conversation, if the sender's site may use it. */
function allowed(sender: MessageSenderLike, conversationId: string) {
  const site = senderSite(sender);
  const parsed = parseConversationId(conversationId);
  if (site === null || parsed?.site !== site) {
    devlog('vault.forbidden');
    return null;
  }
  return parsed;
}

/** A vault failure as a reply; anything else is a bug and propagates. */
function failure(error: unknown): VaultFailure {
  if (!(error instanceof VaultError)) throw error;
  devlog('vault.failed', { error, vault: error.code });
  return error.code === 'keys-lost'
    ? { status: 'keys-lost' }
    : { status: 'error', code: error.code };
}

/**
 * Runs vault requests one at a time per conversation, in the order they
 * arrive. A page reloaded right after a send or a pending chat's move must
 * see what that request stored: its load arrives later, so it waits for the
 * earlier request on the same conversation instead of reading the database
 * halfway through it.
 */
export function createConversationQueue(): <T>(
  conversationIds: readonly string[],
  task: () => Promise<T>,
) => Promise<T> {
  const tails = new Map<string, Promise<void>>();
  return (conversationIds, task) => {
    const earlier = conversationIds.map(
      (id) => tails.get(id) ?? Promise.resolve(),
    );
    const run = Promise.all(earlier).then(task);
    // The next request waits for this one either way; its outcome belongs
    // to the caller.
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    for (const id of conversationIds) tails.set(id, tail);
    void tail.then(() => {
      for (const id of conversationIds) {
        if (tails.get(id) === tail) tails.delete(id);
      }
    });
    return run;
  };
}

/** A prepared value as sent: the seed in base64. */
function preparedItem(value: PreparedValue): PreparedItem {
  return value.kind === 'existing'
    ? value
    : {
        kind: 'new',
        seed: toBase64(value.seed),
        number: value.number,
        site: value.site,
      };
}

/** Registers the vault handlers; returns their removal. */
export function registerVaultHandlers({
  messenger,
  vault,
  tabs,
  hold,
}: VaultHostDeps): () => void {
  const inOrder = createConversationQueue();
  const changed = (conversationId: string, sender: MessageSenderLike): void => {
    void notifyTabs(
      tabs,
      { name: 'vault.changed', conversationId },
      sender.tab?.id,
    );
  };

  const removals = [
    messenger.handle('vault.prepare', async (request, sender) => {
      const conversation = allowed(sender, request.conversationId);
      if (conversation === null) return FORBIDDEN;
      try {
        await hold?.();
        const result = await inOrder([request.conversationId], () =>
          vault.prepareMask({
            conversationId: request.conversationId,
            site: conversation.site,
            status: conversation.kind === 'pending' ? 'pending' : 'active',
            items: request.items,
          }),
        );
        return {
          status: 'ok',
          dateOffsetDays: result.dateOffsetDays,
          items: result.values.map(preparedItem),
        };
      } catch (error) {
        return failure(error);
      }
    }),

    messenger.handle('vault.peek', async (request, sender) => {
      if (allowed(sender, request.conversationId) === null) return FORBIDDEN;
      try {
        const result = await inOrder([request.conversationId], () =>
          vault.peekMask(request.conversationId, request.items),
        );
        return {
          status: 'ok',
          dateOffsetDays: result.dateOffsetDays,
          items: result.values.map(preparedItem),
        };
      } catch (error) {
        return failure(error);
      }
    }),

    messenger.handle('vault.commit', async (request, sender) => {
      // Handling time, queue wait included (dev log only).
      const started = performance.now();
      const conversation = allowed(sender, request.conversationId);
      if (conversation === null) return FORBIDDEN;
      try {
        await hold?.();
        const result = await inOrder([request.conversationId], () =>
          vault.commitMask(
            request.conversationId,
            request.entries.map((entry) => ({
              real: entry.item,
              standIn: entry.standIn,
              standInNormalised: entry.standInNormalised,
              variants: entry.variants,
              locale: entry.locale,
              parent: entry.parent,
            })),
            request.reused,
          ),
        );
        devlog('vault.masked', {
          count: result.inserted,
          ms: performance.now() - started,
        });
        // A pending chat belongs to this tab alone.
        if (result.inserted > 0 && conversation.kind === 'active') {
          changed(request.conversationId, sender);
        }
        return { status: 'ok', items: result.values, missing: result.missing };
      } catch (error) {
        return failure(error);
      }
    }),

    messenger.handle('vault.load', async (request, sender) => {
      if (allowed(sender, request.conversationId) === null) return FORBIDDEN;
      try {
        const loaded = await inOrder([request.conversationId], () =>
          vault.loadConversation(request.conversationId),
        );
        devlog('vault.loaded', { count: loaded.entries.length });
        if (loaded.failed > 0) {
          devlog('vault.load-failed', { count: loaded.failed });
        }
        const standInsById = new Map(
          loaded.entries.map((entry) => [entry.mappingId, entry.surrogate]),
        );
        return {
          status: 'ok',
          mappings: loaded.entries.map((entry) => ({
            standIn: entry.surrogate,
            real: entry.real,
            normalised: entry.normalised,
            type: entry.type,
            subtype: entry.subtype,
            country: entry.country,
            variants: [...entry.variants],
            locale: entry.locale,
            parent:
              entry.parentId === null
                ? null
                : (standInsById.get(entry.parentId) ?? null),
          })),
          failed: loaded.failed,
        };
      } catch (error) {
        return failure(error);
      }
    }),

    // Stand-ins of other conversations of the same site, repeated here by
    // the AI (e.g. its memory): restored only for one distinct real value.
    messenger.handle('vault.lookup', async (request, sender) => {
      const parsed = allowed(sender, request.conversationId);
      if (parsed === null) return FORBIDDEN;
      try {
        const found = await vault.findForeignStandIns(
          parsed.site,
          request.conversationId,
          request.texts,
        );
        if (found.failed > 0) {
          devlog('vault.load-failed', { count: found.failed });
        }
        return {
          status: 'ok',
          results: found.results.map((result): LookupResult =>
            result.status === 'match'
              ? {
                  status: 'match',
                  // The stored form: a joined or re-cased text found it.
                  standIn: result.surrogate,
                  real: result.real,
                  normalised: result.normalised,
                  type: result.type,
                  subtype: result.subtype,
                  variants: [...result.variants],
                  part: result.part,
                }
              : { status: result.status },
          ),
          failed: found.failed,
        };
      } catch (error) {
        return failure(error);
      }
    }),

    messenger.handle('vault.migrate', async (request, sender) => {
      const from = allowed(sender, request.from);
      const to = allowed(sender, request.to);
      if (
        from === null ||
        to === null ||
        from.kind !== 'pending' ||
        to.kind !== 'active'
      ) {
        return FORBIDDEN;
      }
      try {
        const outcome = await inOrder([request.from, request.to], () =>
          vault.migrate(request.from, request.to),
        );
        if (outcome.status === 'nothing') return { status: 'nothing' };
        devlog('vault.migrated', { count: outcome.count });
        if (outcome.dropped > 0) {
          devlog('vault.load-failed', { count: outcome.dropped });
        }
        changed(request.to, sender);
        return { status: 'migrated', count: outcome.count };
      } catch (error) {
        return failure(error);
      }
    }),
  ];

  return () => {
    for (const remove of removals) remove();
  };
}
