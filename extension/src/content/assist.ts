/**
 * Assisted live checks, the tab's side (development builds only; owner,
 * P8.6). The panel (entrypoints/live-check) arms every tab of the site
 * with the run's fictional values; while armed, the tab tells the panel
 * over a port what it saw: dev-log lines (fixed codes, no values), the text
 * each send carried, the titles masked renames carried, and the requests
 * the net's audit found carrying a run value (host and path only). It also
 * answers whether given texts are on screen (yes or no). Nothing is stored;
 * a closed panel disarms the tab.
 */
import type { SiteId } from '@/src/shared/settings.ts';
import { compactForm } from '@/src/core/net/compact.ts';
import { setDevlogTap } from '@/src/shared/devlog.ts';
import { assistHooks } from './assist-hooks.ts';
import { capturePage } from './capture.ts';
import type { NetBridge } from './net-bridge.ts';

/** The port the panel listens on. */
export const ASSIST_PORT = 'promptveil-assist';

/** What the panel sends a tab (browser.tabs.sendMessage). */
export type AssistCommand =
  | {
      readonly start: {
        readonly run: string;
        readonly values: readonly string[];
      };
    }
  | { readonly screen: readonly string[] }
  | { readonly capture: true }
  | { readonly stop: true };

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length <= 200 &&
  value.every((item) => typeof item === 'string' && item.length <= 500);

function parseCommand(message: unknown): AssistCommand | null {
  if (typeof message !== 'object' || message === null) return null;
  const command: unknown = Reflect.get(message, 'promptveilAssist');
  if (typeof command !== 'object' || command === null) return null;
  const start: unknown = Reflect.get(command, 'start');
  if (typeof start === 'object' && start !== null) {
    const run: unknown = Reflect.get(start, 'run');
    const values: unknown = Reflect.get(start, 'values');
    return typeof run === 'string' &&
      /^[0-9a-f]{6,32}$/.test(run) &&
      isStrings(values)
      ? { start: { run, values } }
      : null;
  }
  const screen: unknown = Reflect.get(command, 'screen');
  if (isStrings(screen)) return { screen };
  if (Reflect.get(command, 'capture') === true) return { capture: true };
  return Reflect.get(command, 'stop') === true ? { stop: true } : null;
}

/** The compact forms the audit looks for (a phone also without its 0). */
function auditForms(value: string): string[] {
  const compact = compactForm(value);
  if (compact.length < 6) return [];
  return /^0\d{6,}$/.test(compact) ? [compact, compact.slice(1)] : [compact];
}

export function installAssist(site: SiteId, net: NetBridge): void {
  if (!import.meta.env.DEV) return;
  let run: string | null = null;
  let port: Browser.runtime.Port | null = null;
  /** Keyed form hash → the run value it belongs to. */
  let valueOf = new Map<string, string>();

  const post = (event: Record<string, string>): void => {
    port?.postMessage(event);
  };

  const disarm = (): void => {
    run = null;
    valueOf = new Map();
    setDevlogTap(null);
    assistHooks.sent = null;
    assistHooks.renamed = null;
    net.setAudit([]);
    const open = port;
    port = null;
    open?.disconnect();
  };

  /** The net's recent writes (method, category, transport, path). */
  const writes: string[] = [];
  net.onReport((report) => {
    if (report.event !== 'net.write') return;
    writes.push(
      `${report.method} ${report.category} ${report.transport} ${report.path} checked=${report.checked} result=${report.result}`,
    );
    if (writes.length > 40) writes.shift();
  });

  net.onReport((report) => {
    if (run === null || report.event !== 'net.audit') return;
    const where = `${report.host}${report.path}`;
    if (report.forms.length === 0) {
      post({ kind: 'unaudited', method: report.method, where });
      return;
    }
    for (const hash of report.forms) {
      const value = valueOf.get(hash);
      if (value !== undefined) {
        post({ kind: 'leak', value, method: report.method, where });
      }
    }
  });

  const arm = (next: string, values: readonly string[]): void => {
    if (run === next && port !== null) return;
    disarm();
    const connected = browser.runtime.connect({ name: ASSIST_PORT });
    connected.onDisconnect.addListener(() => {
      if (port === connected) disarm();
    });
    port = connected;
    run = next;
    const forms = values.flatMap((value) =>
      auditForms(value).map((form) => ({ form, value })),
    );
    const hashes = net.setAudit(forms.map(({ form }) => form));
    valueOf = new Map(
      hashes.map((hash, index) => [hash, forms[index]?.value ?? '']),
    );
    setDevlogTap((line) => {
      post({ kind: 'log', line });
    });
    assistHooks.sent = (text) => {
      post({ kind: 'sent', text });
    };
    assistHooks.renamed = (title) => {
      post({ kind: 'renamed', title });
    };
    post({ kind: 'armed', site, run: next });
  };

  browser.runtime.onMessage.addListener((message, sender, respond) => {
    // Only the extension's own pages (no tab), never the site.
    if (sender.id !== browser.runtime.id || sender.tab !== undefined) {
      return undefined;
    }
    const command = parseCommand(message);
    if (command === null) return undefined;
    if ('start' in command) {
      if (!net.isReady()) {
        respond({ armed: false });
        return undefined;
      }
      arm(command.start.run, command.start.values);
      respond({ armed: true });
      return undefined;
    }
    if ('capture' in command) {
      respond({ site, page: capturePage(), writes: [...writes] });
      return undefined;
    }
    if ('screen' in command) {
      const text = document.body.innerText.toLowerCase();
      respond({
        found: command.screen.map((wanted) =>
          text.includes(wanted.toLowerCase()),
        ),
      });
      return undefined;
    }
    disarm();
    respond({ stopped: true });
    return undefined;
  });
}
