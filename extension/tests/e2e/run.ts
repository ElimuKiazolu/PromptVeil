/**
 * Browser checks: the extension in headless Chrome against the local
 * chatgpt.com copy (never the real site). See tests/e2e/README.md.
 *
 *   npm run e2e                      build, then every check in order
 *   npm run e2e -- --shuffle <seed>  every check in a seeded random order
 *   npm run e2e -- --only a,b        only these checks (ids)
 *   npm run e2e -- --no-build        reuse .output/chrome-mv3-e2e
 *   npm run e2e -- --list            print the checks
 *   npm run e2e -- --log <file>      also write every dev-log line of the
 *                                    run to <file> (codes and counts only)
 *   npm run e2e -- --cpu-throttle <n> slow every tab and the offscreen NER
 *                                    document n times (DevTools CPU
 *                                    throttling): a slow-device run
 *   npm run e2e -- --repeat <n>      run the selection n times (each round
 *                                    shuffled with seed + round when
 *                                    shuffling, with new test values)
 *   npm run e2e -- --group <name>    a named selection (send-path)
 *   npm run e2e:stress               the claude.ai send path under 4x and
 *                                    6x throttling, repeated, shuffled
 *
 * The audit always runs last. Exit code 0 only when every check passed.
 */
import { writeFileSync } from 'node:fs';
import { assistedChecks } from './checks/assisted.ts';
import { auditCheck } from './checks/audit.ts';
import type { Check } from './checks/common.ts';
import { carryChecks } from './checks/carry.ts';
import { claudeChecks } from './checks/claude.ts';
import { compatChecks } from './checks/compat.ts';
import { geminiChecks } from './checks/gemini.ts';
import { dictionaryChecks } from './checks/names.ts';
import { liveFixChecks } from './checks/live-fixes.ts';
import { maskingChecks } from './checks/masking.ts';
import { nerChecks } from './checks/ner.ts';
import { newChatChecks } from './checks/new-chat.ts';
import { noticeChecks } from './checks/notices.ts';
import { p10Checks } from './checks/p10.ts';
import { p102Checks } from './checks/p102.ts';
import { conceptChecks } from './checks/concepts.ts';
import { p92Checks } from './checks/p92.ts';
import { release101Checks } from './checks/release-101.ts';
import { dashboardChecks } from './checks/dashboard.ts';
import { addressRestoreChecks } from './checks/address-restore.ts';
import { uploadChecks } from './checks/uploads.ts';
import { releaseGatingChecks } from './checks/release-gating.ts';
import { reviewChecks } from './checks/review.ts';
import { sessionChecks } from './checks/session.ts';
import { siteNameChecks } from './checks/site-names.ts';
import { titleChecks } from './checks/titles.ts';
import { timingChecks } from './checks/timing.ts';
import { writeChecks } from './checks/writes.ts';
import { buildForE2e, e2eExtensionDir } from './build.ts';
import { launch } from './support/browser.ts';
import { startSite } from './support/site.ts';
import { setRound } from './support/values.ts';

const CHECKS: readonly Check[] = [
  ...sessionChecks,
  ...maskingChecks,
  ...timingChecks,
  ...writeChecks,
  ...noticeChecks,
  ...liveFixChecks,
  ...newChatChecks,
  ...nerChecks,
  ...carryChecks,
  ...dictionaryChecks,
  ...claudeChecks,
  ...siteNameChecks,
  ...assistedChecks,
  ...titleChecks,
  ...geminiChecks,
  ...compatChecks,
  ...reviewChecks,
  ...p92Checks,
  ...p10Checks,
  ...p102Checks,
  ...conceptChecks,
  ...releaseGatingChecks,
  ...release101Checks,
  ...dashboardChecks,
  ...addressRestoreChecks,
  ...uploadChecks,
];

/**
 * Named selections. send-path: every check on the claude.ai send path and
 * the surfaces P8.4 added around it (composer and edit-box sends, cross-chat
 * restore, consistent stand-ins, titles and renames, background telemetry).
 */
const GROUPS: Readonly<Record<string, readonly string[]>> = {
  'send-path': [
    'claude-masked-send',
    'claude-new-chat-migration',
    'claude-edit-box',
    'claude-send-before-long-write',
    'claude-memory-cross-chat',
    'claude-joined-name-restore',
    'claude-rename-write-check',
    'claude-rename-short-titles',
    'claude-telemetry-silent',
    'site-consistent-stand-ins',
    'name-first-read-as-org',
    'cross-chat-whole-over-part',
    'name-partial-masked-whole',
    'titles-sidebar-restored',
    'titles-header-restored',
    'titles-name-part-restored',
    'memory-label-glued',
    'rename-masked',
    'rename-unparseable-blocked',
    'rename-stalled-blocked',
    'background-silent',
    'draft-rules-armed-before-ner',
  ],
};

/**
 * Longest a check may run (times the CPU throttling rate): past it the check
 * fails with its dev log and its tabs are closed, so one hung check cannot
 * hold up the run.
 */
const CHECK_TIMEOUT_MS = 180_000;

/** Lines of a timed-out check's dev log printed with its failure. */
const TIMEOUT_LOG_LINES = 60;

class CheckTimeout extends Error {
  constructor(ms: number) {
    super(`timed out after ${(ms / 1000).toFixed(0)} s`);
    this.name = 'CheckTimeout';
  }
}

/** The check's result, or a CheckTimeout after `ms`. */
function withinLimit(
  work: Promise<string | undefined>,
  ms: number,
): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new CheckTimeout(ms));
    }, ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

interface Options {
  readonly seed: number | null;
  readonly only: ReadonlySet<string> | null;
  readonly build: boolean;
  readonly list: boolean;
  /** Where to write the run's dev-log lines, if anywhere. */
  readonly log: string | null;
  /** CPU throttling rate for tabs and the NER document (1: none). */
  readonly cpuThrottle: number;
  /** How many rounds of the selection. */
  readonly repeat: number;
}

function parseOptions(args: readonly string[]): Options {
  const valueOf = (flag: string): string | null => {
    const at = args.indexOf(flag);
    if (at < 0) return null;
    const value = args[at + 1];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    return value;
  };
  const seedText = valueOf('--shuffle');
  const seed = seedText === null ? null : Number(seedText);
  if (seed !== null && !Number.isInteger(seed))
    throw new Error('--shuffle needs an integer');
  const onlyText = valueOf('--only');
  const groupName = valueOf('--group');
  const group = groupName === null ? null : GROUPS[groupName];
  if (group === undefined) throw new Error(`unknown group: ${groupName ?? ''}`);
  const only =
    onlyText === null && group === null
      ? null
      : new Set([...(onlyText?.split(',') ?? []), ...(group ?? [])]);
  const whole = (flag: string, fallback: number): number => {
    const text = valueOf(flag);
    const value = text === null ? fallback : Number(text);
    if (!Number.isInteger(value) || value < 1)
      throw new Error(`${flag} needs a whole number of 1 or more`);
    return value;
  };
  if (only) {
    const unknown = [...only].filter(
      (id) => id !== auditCheck.id && !CHECKS.some((c) => c.id === id),
    );
    if (unknown.length > 0)
      throw new Error(`unknown checks: ${unknown.join(', ')}`);
  }
  return {
    seed,
    only,
    build: !args.includes('--no-build'),
    list: args.includes('--list'),
    log: valueOf('--log'),
    cpuThrottle: whole('--cpu-throttle', 1),
    repeat: whole('--repeat', 1),
  };
}

/** Seeded Fisher–Yates (linear congruential generator). */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let state = seed >>> 0;
  const next = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    const a = out[i];
    const b = out[j];
    if (a === undefined || b === undefined) continue;
    out[i] = b;
    out[j] = a;
  }
  return out;
}

const options = parseOptions(process.argv.slice(2));
if (options.list) {
  for (const check of [...CHECKS, auditCheck]) {
    console.log(
      `${check.id.padEnd(24)} ${check.phase.padEnd(5)} ${check.title}`,
    );
  }
  process.exit(0);
}

const selected = CHECKS.filter((c) => options.only?.has(c.id) ?? true);
/** Each round's order: shuffled with seed + round when shuffling. */
const rounds = Array.from({ length: options.repeat }, (_, round) =>
  options.seed === null ? selected : shuffled(selected, options.seed + round),
);
if (options.build) {
  console.log('building .output/chrome-mv3-e2e …');
  await buildForE2e();
}

const site = await startSite();
const harness = await launch(site, e2eExtensionDir(), {
  cpuThrottle: options.cpuThrottle,
});
const results: { check: Check; ok: boolean; ms: number; note: string }[] = [];
const runs: { check: Check; round: number }[] = [
  ...rounds.flatMap((order, round) => order.map((check) => ({ check, round }))),
  { check: auditCheck, round: 0 },
];
try {
  for (const { check, round } of runs) {
    // A repeated check masks new values; its requests and log lines are
    // filed under its id and round, for the audit's leak report.
    setRound(round);
    const label = round === 0 ? check.id : `${check.id}#${round.toString()}`;
    harness.logs.current = label;
    site.currentCheck = label;
    const started = Date.now();
    let ok = true;
    let note = '';
    const limit = CHECK_TIMEOUT_MS * options.cpuThrottle;
    const work = check.run(harness);
    try {
      note = (await withinLimit(work, limit)) ?? '';
    } catch (error) {
      ok = false;
      note = error instanceof Error ? error.message : String(error);
      if (error instanceof CheckTimeout) {
        // The hung check's later outcome no longer counts; its tabs go, so
        // the next check starts clean.
        work.catch((late: unknown) => {
          console.log(
            `  (${label} ended after its timeout: ${late instanceof Error ? late.message : String(late)})`,
          );
        });
        for (const page of await harness.browser.pages()) {
          if (!page.isClosed()) await page.close();
        }
        note = [
          note,
          `dev log of ${label}:`,
          ...harness.logs
            .ofCheck(label)
            .slice(-TIMEOUT_LOG_LINES)
            .map((line) => `  ${line.source} ${line.text}`),
        ].join('\n');
      }
    }
    const ms = Date.now() - started;
    results.push({ check, ok, ms, note });
    console.log(
      `${ok ? 'PASS' : 'FAIL'} ${label} (${(ms / 1000).toFixed(1)} s)${note ? ` — ${note}` : ''}`,
    );
  }
} finally {
  await harness.close();
  await site.close();
  if (options.log !== null) {
    writeFileSync(
      options.log,
      harness.logs.lines
        .map((line) => `${line.source} ${line.text}`)
        .join('\n'),
    );
  }
}

const failed = results.filter((r) => !r.ok);
const throttling = harness.throttling();
console.log(
  `\n${(results.length - failed.length).toString()}/${results.length.toString()} passed · order: ${
    options.seed === null
      ? 'normal'
      : `shuffled (seed ${options.seed.toString()})`
  }${options.repeat > 1 ? ` · ${options.repeat.toString()} rounds` : ''}${
    options.cpuThrottle > 1
      ? ` · CPU throttled ${options.cpuThrottle.toString()}x (${throttling.applied.toString()} targets, documents ${throttling.documents.join(' ') || 'none'}${
          throttling.failed.length > 0
            ? `; not applied: ${throttling.failed.join('; ')}`
            : ''
        })`
      : ''
  }`,
);
process.exit(failed.length === 0 ? 0 : 1);
