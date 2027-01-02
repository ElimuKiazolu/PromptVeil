/**
 * The web dashboard's handler (P16; src/shared/dashboard-protocol.ts), on
 * runtime.onMessageExternal. Only the dashboard page itself is answered:
 * the top frame of a tab whose URL is exactly DASHBOARD_ORIGIN +
 * DASHBOARD_PATH, not another extension; every other sender gets
 * "forbidden" and nothing is read. Requests outside the schema are bad
 * requests. Each tab may ask at most RATE_LIMIT times per RATE_WINDOW_MS.
 * Nothing here writes: the answers are summaries built in
 * src/core/dashboard/summary.ts.
 */
import {
  settingsOverview,
  siteStatuses,
  summariseLog,
  summaryStart,
} from '@/src/core/dashboard/summary.ts';
import type { LogEntry, LogFilter } from '@/src/core/vault/log.ts';
import {
  DASHBOARD_ORIGIN,
  DASHBOARD_PATH,
  parseDashboardRequest,
  type DashboardError,
  type DashboardRequest,
  type DashboardResponse,
} from '@/src/shared/dashboard-protocol.ts';
import type { MessageSenderLike } from '@/src/shared/messaging.ts';
import type { Settings, SiteId } from '@/src/shared/settings.ts';

export const RATE_LIMIT = 30;
export const RATE_WINDOW_MS = 10_000;

export type ExternalListener = (
  message: unknown,
  sender: MessageSenderLike & { origin?: string },
  sendResponse: (response: DashboardResponse) => void,
) => boolean | undefined;

export interface DashboardHostDeps {
  readonly onMessageExternal: {
    addListener(listener: ExternalListener): void;
    removeListener(listener: ExternalListener): void;
  };
  readonly version: string;
  readonly sites: () => readonly {
    readonly id: SiteId;
    readonly name: string;
  }[];
  readonly readSettings: () => Promise<Settings>;
  readonly listLogs: (filter: LogFilter) => Promise<readonly LogEntry[]>;
  readonly openOptions: () => Promise<void>;
  readonly now?: () => number;
  /** Told of a failure the page only sees as "unavailable". */
  readonly failed?: (error: unknown) => void;
}

/** True only for the dashboard page's top frame in a tab. */
export function isDashboardPage(
  sender: MessageSenderLike & { origin?: string },
): boolean {
  if (sender.id !== undefined) return false;
  if (sender.tab?.id === undefined || sender.frameId !== 0) return false;
  if (sender.url === undefined || !URL.canParse(sender.url)) return false;
  const url = new URL(sender.url);
  if (url.origin !== DASHBOARD_ORIGIN || url.pathname !== DASHBOARD_PATH) {
    return false;
  }
  return sender.origin === undefined || sender.origin === DASHBOARD_ORIGIN;
}

const refusal = (error: DashboardError): DashboardResponse => ({
  v: 1,
  ok: false,
  error,
});

export function registerDashboardHandler(deps: DashboardHostDeps): () => void {
  const now = deps.now ?? Date.now;
  const asked = new Map<number, number[]>();

  const withinLimit = (tab: number): boolean => {
    const since = now() - RATE_WINDOW_MS;
    const times = (asked.get(tab) ?? []).filter((t) => t > since);
    if (times.length >= RATE_LIMIT) {
      asked.set(tab, times);
      return false;
    }
    times.push(now());
    asked.set(tab, times);
    // Tabs that stopped asking are forgotten.
    for (const [other, list] of asked) {
      if (list.every((t) => t <= since)) asked.delete(other);
    }
    return true;
  };

  const answer = async (
    request: DashboardRequest,
  ): Promise<DashboardResponse> => {
    switch (request.type) {
      case 'status': {
        const settings = await deps.readSettings();
        return {
          v: 1,
          ok: true,
          type: 'status',
          data: {
            version: deps.version,
            enabled: settings.enabled,
            sites: siteStatuses(settings, deps.sites(), now()),
          },
        };
      }
      case 'log-summary': {
        const at = now();
        const rows = await deps.listLogs({ from: summaryStart(at), to: at });
        return {
          v: 1,
          ok: true,
          type: 'log-summary',
          data: summariseLog(rows, at),
        };
      }
      case 'settings':
        return {
          v: 1,
          ok: true,
          type: 'settings',
          data: settingsOverview(await deps.readSettings()),
        };
      case 'open-options':
        await deps.openOptions();
        return { v: 1, ok: true, type: 'open-options', data: null };
    }
  };

  const listener: ExternalListener = (message, sender, sendResponse) => {
    if (!isDashboardPage(sender)) {
      sendResponse(refusal('forbidden'));
      return undefined;
    }
    const request = parseDashboardRequest(message);
    if (request === null) {
      sendResponse(refusal('bad-request'));
      return undefined;
    }
    if (!withinLimit(sender.tab?.id ?? -1)) {
      sendResponse(refusal('busy'));
      return undefined;
    }
    answer(request).then(sendResponse, (error: unknown) => {
      deps.failed?.(error);
      sendResponse(refusal('unavailable'));
    });
    return true;
  };
  deps.onMessageExternal.addListener(listener);
  return () => {
    deps.onMessageExternal.removeListener(listener);
  };
}
