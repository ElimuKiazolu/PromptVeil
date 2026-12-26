/**
 * npm run live: the live checks on the real sites, on the dedicated profile
 * (owner, P8.6). Reloads the extension from the devlogs build, checks the
 * loaded build is the one on disk, runs the checks site by site within a
 * message budget, audits every captured request and writes the report.
 *
 *   npm run live                         every site and check
 *   npm run live -- --site gemini        one or more sites (comma list)
 *   npm run live -- --check plain-rename one or more checks
 *   npm run live -- --budget 20          messages per site (default 20)
 *   npm run live -- --timeout 300        seconds per check (default 300)
 *   npm run live -- --no-reload          keep the loaded build
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEVLOGS_DIR, readConfig } from './config.ts';
import {
  challenges,
  conversationShot,
  launchLive,
  type LiveBrowser,
} from './browser.ts';
import { LIVE_CHECKS, type CheckContext, type LiveCheck } from './checks.ts';
import { auditRequests } from './lib/audit.ts';
import { Budget, BudgetExceeded } from './lib/budget.ts';
import { redact } from './lib/redact.ts';
import {
  geminiVerdict,
  mergeVerdict,
  renderReport,
  type RunSummary,
} from './lib/report.ts';
import { SiteStopped } from './lib/stops.ts';
import { SITES, type CheckResult, type SiteId } from './lib/types.ts';
import { DriverError, SiteDriver } from './sites.ts';
import { runValues } from './values.ts';

/** The order checks run in, per site (later checks use earlier chats). */
const ORDER: Readonly<Record<SiteId, readonly string[]>> = {
  chatgpt: [
    'consistent-stand-ins',
    'first-name-part',
    'whole-name-restore',
    'names-masked',
    'masked-rename',
    'plain-rename',
    'draft-arming',
    'hope-fresh',
    'hope-carry',
    'mark-carry',
  ],
  claude: [
    'consistent-stand-ins',
    'first-name-part',
    'whole-name-restore',
    'memory-line',
    'masked-rename',
    'plain-rename',
    'draft-arming',
    'hope-fresh',
    'hope-carry',
    'mark-carry',
  ],
  gemini: [
    'masked-send',
    'clean-send',
    'edit-update-enter',
    'regenerate',
    'masked-rename',
    'plain-rename',
    'draft-arming',
    'strict-blocking',
    'fail-closed-reload',
  ],
};

const flag = (name: string): string | null => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? null : (process.argv[at + 1] ?? null);
};
const list = (name: string): string[] | null =>
  flag(name)
    ?.split(',')
    .map((item) => item.trim()) ?? null;

const stamp = (date: Date): string =>
  date.toISOString().slice(0, 16).replace('T', '-').replace(':', '');

class CheckTimeout extends Error {
  constructor(seconds: number) {
    super(`timed out after ${seconds.toString()} s`);
    this.name = 'CheckTimeout';
  }
}

async function runSite(
  live: LiveBrowser,
  site: SiteId,
  checks: readonly LiveCheck[],
  shared: {
    budget: Budget;
    values: ReturnType<typeof runValues>;
    notes: string[];
    dir: string;
    timeout: number;
  },
): Promise<{ results: CheckResult[]; stopped: string | null }> {
  const results: CheckResult[] = [];
  let driver: SiteDriver | null = null;
  const extras: SiteDriver[] = [];
  const state = new Map<string, string>();
  const ctx: CheckContext = {
    live,
    site,
    budget: shared.budget,
    values: shared.values,
    state,
    notes: shared.notes,
    // The tab is kept before its composer is awaited, so a stop page met
    // while opening is still there for the failure screenshot.
    async driver() {
      if (driver === null) {
        driver = await SiteDriver.load(live, site, shared.budget);
        await driver.ready();
      }
      return driver;
    },
    async reopen() {
      await driver?.close();
      driver = await SiteDriver.load(live, site, shared.budget);
      await driver.ready();
      return driver;
    },
    async extraTab() {
      const tab = await SiteDriver.open(live, site, shared.budget);
      extras.push(tab);
      return tab;
    },
  };
  let stopped: string | null = null;
  let budgetOut = false;
  for (const check of checks) {
    const base = { site, id: check.id, title: check.title, klass: check.klass };
    if (stopped !== null || budgetOut) {
      results.push({
        ...base,
        status: stopped !== null ? 'stopped' : 'not-run',
        note: stopped !== null ? `site stopped: ${stopped}` : 'budget used up',
        ms: 0,
        logs: [],
        screenshot: null,
      });
      continue;
    }
    const label = `${site}:${check.id}`;
    live.log.current = label;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      // Started inside a promise, so a check that throws before it awaits
      // anything is its own failure, never the run's.
      Promise.resolve().then(() => check.run(ctx)),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new CheckTimeout(shared.timeout));
        }, shared.timeout * 1_000);
      }),
    ]).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    clearTimeout(timer);
    const ms = Date.now() - started;
    const logs = live.log.ofCheck(label).map(redact);
    if (outcome.ok) {
      results.push({
        ...base,
        status: outcome.value.status,
        note: outcome.value.note,
        ms,
        logs: logs.slice(-12),
        screenshot: null,
      });
      continue;
    }
    const { error } = outcome;
    if (error instanceof SiteStopped) stopped = error.reason;
    if (error instanceof BudgetExceeded) budgetOut = true;
    const status =
      error instanceof SiteStopped
        ? 'stopped'
        : error instanceof BudgetExceeded
          ? 'not-run'
          : error instanceof DriverError
            ? 'error'
            : 'fail';
    let screenshot: string | null = null;
    const page = (driver as SiteDriver | null)?.page;
    if (page !== undefined && !page.isClosed()) {
      const file = `${site}-${check.id}.png` as const;
      const taken = await conversationShot(
        page,
        join(shared.dir, file) as `${string}.png`,
      ).catch(() => false);
      if (taken) screenshot = file;
    }
    results.push({
      ...base,
      status,
      note: error instanceof Error ? error.message : String(error),
      ms,
      logs: logs.slice(-80),
      screenshot,
    });
    if (error instanceof CheckTimeout) {
      // The timed-out check may still hold the tab: start the next afresh.
      await (driver as SiteDriver | null)?.close();
      driver = null;
    }
  }
  live.log.current = '';
  for (const tab of extras) await tab.close();
  await (driver as SiteDriver | null)?.close();
  return { results, stopped };
}

async function main(): Promise<void> {
  if (!existsSync(DEVLOGS_DIR)) {
    throw new Error('no .output/chrome-mv3-devlogs: run npm run build:devlogs');
  }
  const sites = (list('site') ?? [...SITES]).filter((site): site is SiteId =>
    (SITES as readonly string[]).includes(site),
  );
  const only = list('check');
  const budget = new Budget(Number(flag('budget') ?? 20));
  const timeout = Number(flag('timeout') ?? 300);
  const started = new Date();
  const dir = join(readConfig().reportsDir, stamp(started));
  mkdirSync(dir, { recursive: true });
  const live = await launchLive();
  const values = runValues();
  const notes: string[] = [];
  const results: CheckResult[] = [];
  const stopped: Partial<Record<SiteId, string>> = {};
  let build = 'not checked';
  let error: string | null = null;
  try {
    if (process.argv.includes('--no-reload')) {
      build = 'not reloaded (--no-reload)';
    } else {
      await live.reloadExtension();
    }
    const { loaded, disk } = await live.buildStamp();
    if (loaded !== disk) {
      throw new Error(
        'the loaded extension is not the devlogs build on disk (is the profile loading another folder?)',
      );
    }
    build = `${build === 'not checked' ? '' : `${build}, `}devlogs background.js ${disk.slice(0, 12)}`;
    for (const site of sites) {
      const checks = ORDER[site]
        .filter((id) => only === null || only.includes(id))
        .map((id) => LIVE_CHECKS.find((check) => check.id === id))
        .filter((check): check is LiveCheck => check !== undefined);
      if (checks.length === 0) continue;
      console.info(`${site}: ${checks.length.toString()} checks`);
      const outcome = await runSite(live, site, checks, {
        budget,
        values,
        notes,
        dir,
        timeout,
      });
      results.push(...outcome.results);
      if (outcome.stopped !== null) stopped[site] = outcome.stopped;
      for (const r of outcome.results) {
        console.info(`  ${r.status.padEnd(8)} ${r.id} ${redact(r.note)}`);
      }
    }
  } catch (caught) {
    error = redact(caught instanceof Error ? caught.message : String(caught));
    process.exitCode = 1;
  } finally {
    const summary: RunSummary = {
      started: started.toISOString().slice(0, 16).replace('T', ' '),
      finished: new Date().toISOString().slice(0, 16).replace('T', ' '),
      build,
      sites,
      messages: Object.fromEntries(
        sites.map((site) => [site, budget.count(site)]),
      ),
      stopped,
      results,
      leaks: auditRequests(live.requests, values.real),
      requests: live.requests.length,
      notes: notes.map(redact),
      expected: SITES.flatMap((site) =>
        ORDER[site]
          .filter((id) =>
            LIVE_CHECKS.some(
              (c) =>
                c.id === id && c.klass === 'gating' && c.sites.includes(site),
            ),
          )
          .map((id) => ({ site, id })),
      ),
      error,
      challenges: [...challenges],
    };
    writeFileSync(join(dir, 'report.md'), renderReport(summary));
    writeFileSync(
      join(dir, 'report.json'),
      `${JSON.stringify(summary, null, 2)}\n`,
    );
    await live.close();
    const merge = mergeVerdict(summary);
    const gemini = geminiVerdict(summary);
    console.info(`merge to main: ${merge.allowed ? 'allowed' : 'not allowed'}`);
    console.info(`ship Gemini: ${gemini.allowed ? 'allowed' : 'not allowed'}`);
    console.info(`report: ${join(dir, 'report.md')}`);
    if (error !== null) console.info(`run ended early: ${error}`);
  }
}

await main();
