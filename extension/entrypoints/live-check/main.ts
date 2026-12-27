/**
 * Assisted live checks (development builds only; owner, P8.6): for a site
 * that challenges automation. Open with `promptveilDev.liveCheck('claude')`
 * in the service worker's console. The page makes fictional values for the
 * run, lists the site's checks with the text to send, arms the site's tabs
 * (they report what the extension saw over a port), checks each step when
 * asked and exports the report in the live harness's format. Values and
 * events stay in this page's memory.
 */
import '@/src/ui/theme.css';
import { ASSIST_PORT } from '@/src/content/assist.ts';
import {
  assistedChecks,
  assistedSummary,
  checkVerdict,
  verifyStep,
  type AssistCheck,
  type AssistEvent,
  type AssistedResult,
  type StepVerdict,
} from '@/src/dev/live/assisted.ts';
import { mergeVerdict, renderReport } from '@/src/dev/live/report.ts';
import type { SiteId } from '@/src/dev/live/types.ts';
import { createRunValues, type RunValues } from '@/src/dev/live/values.ts';

const ORIGINS: Readonly<Record<'chatgpt' | 'claude', string>> = {
  chatgpt: 'https://chatgpt.com',
  claude: 'https://claude.ai',
};
const NAMES: Readonly<Record<'chatgpt' | 'claude', string>> = {
  chatgpt: 'chatgpt.com',
  claude: 'claude.ai',
};
/** How often the page arms tabs that are not armed (reloads, new tabs). */
const ARM_EVERY_MS = 3_000;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

const json = async (path: string): Promise<unknown> => {
  const response = await fetch(browser.runtime.getURL(path as '/'));
  if (!response.ok) throw new Error(`could not load ${path}`);
  return response.json();
};

const words = (list: unknown): string[] => {
  const en: unknown = (list as { words?: { en?: unknown } }).words?.en;
  return Array.isArray(en)
    ? en.filter((w): w is string => typeof w === 'string')
    : [];
};

async function loadLists() {
  const [index, ordinary, common, publicNames] = await Promise.all([
    json('/data/names.json'),
    json('/lists/ordinary-words.json'),
    json('/lists/common-words.json'),
    json('/lists/public-names.json'),
  ]);
  const names = index as { locales: string[]; groups: Record<string, string> };
  const people = (publicNames as { people?: unknown }).people;
  const given = new Set<string>();
  for (const [masks, list] of Object.entries(names.groups)) {
    const [female, male, neutral] = masks.split(',').map(Number);
    if (female !== 0 || male !== 0 || neutral !== 0) {
      for (const name of list.split('|')) given.add(name);
    }
  }
  return {
    lists: {
      index: names,
      ordinary: new Set([...words(ordinary), ...words(common)]),
      publicPeople: new Set(
        Array.isArray(people)
          ? people.filter((p): p is string => typeof p === 'string')
          : [],
      ),
    },
    isGivenName: (word: string) => given.has(word.toLowerCase()),
  };
}

const parseEvent = (message: unknown): AssistEvent | 'armed' | null => {
  if (typeof message !== 'object' || message === null) return null;
  const get = (key: string): string | null => {
    const value: unknown = Reflect.get(message, key);
    return typeof value === 'string' ? value : null;
  };
  const kind = get('kind');
  if (kind === 'armed') return 'armed';
  if (kind === 'log') {
    const line = get('line');
    return line === null ? null : { kind, line };
  }
  if (kind === 'sent') {
    const text = get('text');
    return text === null ? null : { kind, text };
  }
  if (kind === 'renamed') {
    const title = get('title');
    return title === null ? null : { kind, title };
  }
  const method = get('method');
  const where = get('where');
  if (method === null || where === null) return null;
  if (kind === 'unaudited') return { kind, method, where };
  if (kind === 'leak') {
    const value = get('value');
    return value === null ? null : { kind, value, method, where };
  }
  return null;
};

async function main(): Promise<void> {
  const app = document.getElementById('app');
  if (!app) return;
  const requested = new URL(location.href).searchParams.get('site');
  if (requested !== 'chatgpt' && requested !== 'claude') {
    app.append(
      el(
        'p',
        'text-brick',
        "Open with promptveilDev.liveCheck('claude') or ('chatgpt').",
      ),
    );
    return;
  }
  const site: SiteId = requested;
  const origin = ORIGINS[requested];
  const { lists, isGivenName } = await loadLists();
  const random = crypto.getRandomValues(new Uint8Array(16));
  const values: RunValues = createRunValues(random, lists);
  const checks = assistedChecks(site, values, { isGivenName });
  const started = new Date();
  const version = browser.runtime.getManifest().version;

  /** Every event of the run, in order. */
  const events: AssistEvent[] = [];
  const audit: { check: string; event: AssistEvent }[] = [];
  let currentCheck = '';
  const ports = new Set<Browser.runtime.Port>();
  const status = el('p', 'mt-2 text-sm');
  const showStatus = (): void => {
    const leaks = audit.filter(({ event }) => event.kind === 'leak').length;
    const unread = audit.length - leaks;
    status.textContent = `${ports.size.toString()} ${NAMES[requested]} tab(s) armed · ${leaks.toString()} leak(s) seen · ${unread.toString()} request(s) not audited. Use one tab of ${NAMES[requested]} in this Chrome, with the devlogs build; keep this page open.`;
  };

  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== ASSIST_PORT) return;
    const url = port.sender?.tab?.url ?? '';
    if (!url.startsWith(`${origin}/`)) {
      port.disconnect();
      return;
    }
    ports.add(port);
    showStatus();
    port.onDisconnect.addListener(() => {
      ports.delete(port);
      showStatus();
    });
    port.onMessage.addListener((message: unknown) => {
      const event = parseEvent(message);
      if (event === null || event === 'armed') return;
      events.push(event);
      if (event.kind === 'leak' || event.kind === 'unaudited') {
        audit.push({ check: currentCheck, event });
        showStatus();
      }
    });
  });

  const tabs = async () =>
    (await browser.tabs.query({ url: `${origin}/*` })).flatMap((tab) =>
      tab.id === undefined ? [] : [tab.id],
    );
  const arm = async (): Promise<void> => {
    for (const id of await tabs()) {
      await browser.tabs
        .sendMessage(id, {
          promptveilAssist: { start: { run: values.id, values: values.real } },
        })
        .catch(() => undefined);
    }
  };
  void arm();
  setInterval(() => void arm(), ARM_EVERY_MS);

  /** Asks every tab which texts are on screen (any tab counts). */
  const screen = async (
    texts: readonly string[],
  ): Promise<Map<string, boolean>> => {
    const found = new Map(texts.map((text) => [text, false]));
    if (texts.length === 0) return found;
    for (const id of await tabs()) {
      const answer: unknown = await browser.tabs
        .sendMessage(id, { promptveilAssist: { screen: texts } })
        .catch(() => null);
      const list: unknown =
        typeof answer === 'object' && answer !== null
          ? Reflect.get(answer, 'found')
          : null;
      if (!Array.isArray(list)) continue;
      texts.forEach((text, index) => {
        if (list[index] === true) found.set(text, true);
      });
    }
    return found;
  };

  const results = new Map<string, AssistedResult>();
  const header = el('header', '');
  header.append(
    el(
      'h1',
      'text-xl font-medium text-spruce',
      `Assisted live checks: ${NAMES[requested]}`,
    ),
    el(
      'p',
      'mt-1 text-sm',
      `Run ${values.id} · build ${version} (devlogs). For each step: press Start (the text is copied), do it in the site's tab, then press Check. Fictional values only; nothing leaves this browser.`,
    ),
    status,
  );
  app.append(header);
  showStatus();

  const renderCheck = (check: AssistCheck): HTMLElement => {
    const box = el(
      'section',
      'mt-4 rounded-lg border border-sage bg-white p-4',
    );
    box.append(
      el(
        'h2',
        'font-medium',
        `${check.id} (${check.klass === 'gating' ? 'Gating' : 'Watch'})`,
      ),
      el('p', 'text-sm', check.title),
    );
    const verdicts: (StepVerdict | null)[] = check.steps.map(() => null);
    const state = new Map<string, string>();
    const checkStart = { at: 0, mark: 0 };
    const result = el('p', 'mt-2 text-sm font-medium');
    const finish = (): void => {
      // A failed step decides the check at once; else all steps must pass.
      const failed = verdicts.find(
        (v): v is StepVerdict =>
          v !== null && v.status !== 'pass' && v.status !== 'observed',
      );
      const final = failed ?? checkVerdict(verdicts);
      if (final === null) return;
      result.textContent = `${final.status}: ${final.note}`;
      results.set(check.id, {
        check,
        verdict: final,
        ms: Date.now() - checkStart.at,
        events: events.slice(checkStart.mark),
      });
    };
    check.steps.forEach((step, index) => {
      const row = el('div', 'mt-3 border-t border-mist pt-2');
      row.append(
        el('p', 'text-sm', `${(index + 1).toString()}. ${step.instruction}`),
      );
      if (step.copy !== null && step.copy !== '') {
        row.append(
          el(
            'pre',
            'mt-1 whitespace-pre-wrap rounded bg-mist p-2 text-sm',
            step.copy,
          ),
        );
      }
      const verdictLine = el('p', 'text-sm');
      let mark = 0;
      const start = el(
        'button',
        'mr-2 mt-2 rounded bg-spruce px-3 py-1 text-sm text-mist',
        'Start',
      );
      const verify = el(
        'button',
        'mt-2 rounded border border-spruce px-3 py-1 text-sm',
        'Check',
      );
      start.addEventListener('click', () => {
        currentCheck = check.id;
        if (index === 0) {
          checkStart.at = Date.now();
          checkStart.mark = events.length;
        }
        mark = events.length;
        verdictLine.textContent = 'started';
        if (step.copy !== null && step.copy !== '') {
          void navigator.clipboard.writeText(step.copy).then(
            () => {
              verdictLine.textContent = 'started · text copied';
            },
            () => {
              verdictLine.textContent = 'started · copy the text by hand';
            },
          );
        }
      });
      verify.addEventListener('click', () => {
        void (async () => {
          const shown = await screen(step.screen?.(state, values) ?? []);
          const verdict = verifyStep(step, {
            events: events.slice(mark),
            screen: shown,
            state,
            values,
          });
          verdicts[index] = verdict;
          verdictLine.textContent = `${verdict.status}${verdict.note === '' ? '' : `: ${verdict.note}`}`;
          finish();
        })();
      });
      row.append(start, verify, verdictLine);
      box.append(row);
    });
    box.append(result);
    return box;
  };
  for (const check of checks) app.append(renderCheck(check));

  const download = (name: string, text: string, type: string): void => {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const link = el('a', '');
    link.href = url;
    link.download = name;
    link.click();
    URL.revokeObjectURL(url);
  };
  const footer = el('footer', 'mt-6');
  const save = el(
    'button',
    'rounded bg-spruce px-4 py-2 text-mist',
    'Download report',
  );
  const verdictLine = el('p', 'mt-2 text-sm');
  save.addEventListener('click', () => {
    const summary = assistedSummary({
      site,
      started,
      finished: new Date(),
      build: `devlogs ${version}`,
      results: checks.map(
        (check) =>
          results.get(check.id) ?? { check, verdict: null, ms: 0, events: [] },
      ),
      audit,
    });
    const stamp = summary.started.replace(' ', '-').replace(':', '');
    download(
      `assisted-${site}-${stamp}.md`,
      renderReport(summary),
      'text/markdown',
    );
    download(
      `assisted-${site}-${stamp}.json`,
      `${JSON.stringify(summary, null, 2)}\n`,
      'application/json',
    );
    const merge = mergeVerdict(summary);
    verdictLine.textContent = `Merge to main (this report alone): ${merge.allowed ? 'allowed' : `not allowed (${merge.why.slice(0, 3).join('; ')})`}. Save both files in your live-run reports folder.`;
  });
  footer.append(save, verdictLine);
  app.append(footer);
}

void main();
