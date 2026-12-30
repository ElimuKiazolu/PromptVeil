/**
 * The service worker's privacy-log handlers (see src/shared/log-protocol.ts).
 * A site's tab adds rows for its own site and conversations only; the
 * options page lists, clears and shows real values.
 */
import { VaultError } from '@/src/core/vault/errors.ts';
import type { VaultService } from '@/src/core/vault/service.ts';
import { parseConversationId } from '@/src/shared/conversation-id.ts';
import type { Messenger, Protocol } from '@/src/shared/messaging.ts';
import type { VaultFailure } from '@/src/shared/vault-protocol.ts';
import { isExtensionPage, senderSite } from './sites.ts';

const FORBIDDEN: VaultFailure = { status: 'error', code: 'forbidden' };

function failure(error: unknown): VaultFailure {
  if (!(error instanceof VaultError)) throw error;
  return error.code === 'keys-lost'
    ? { status: 'keys-lost' }
    : { status: 'error', code: error.code };
}

export function registerLogHandlers({
  messenger,
  vault,
  origin,
}: {
  messenger: Messenger<Protocol>;
  vault: VaultService;
  origin: string;
}): () => void {
  const options = (sender: Parameters<typeof senderSite>[0]): boolean =>
    isExtensionPage(sender, origin, ['/options.html']);
  const removals = [
    messenger.handle('log.add', async (entry, sender) => {
      const site = senderSite(sender);
      if (site === null || entry.site !== site) return FORBIDDEN;
      if (
        entry.conversationId !== null &&
        parseConversationId(entry.conversationId)?.site !== site
      ) {
        return FORBIDDEN;
      }
      try {
        await vault.addLog(entry);
        return { status: 'ok' };
      } catch (error) {
        return failure(error);
      }
    }),
    messenger.handle('log.list', async (filter, sender) => {
      if (!options(sender)) return FORBIDDEN;
      try {
        return { status: 'ok', rows: await vault.listLogs(filter) };
      } catch (error) {
        return failure(error);
      }
    }),
    messenger.handle('log.clear', async (_request, sender) => {
      if (!options(sender)) return FORBIDDEN;
      try {
        await vault.clearLogs();
        return { status: 'ok' };
      } catch (error) {
        return failure(error);
      }
    }),
    messenger.handle('log.count', async (_request, sender) => {
      if (!options(sender)) return FORBIDDEN;
      try {
        return { status: 'ok', rows: await vault.countLogs() };
      } catch (error) {
        return failure(error);
      }
    }),
    messenger.handle('log.reveal', async ({ id }, sender) => {
      if (!options(sender)) return FORBIDDEN;
      try {
        return { status: 'ok', values: await vault.revealLog(id) };
      } catch (error) {
        return failure(error);
      }
    }),
  ];
  return () => {
    for (const remove of removals) remove();
  };
}
