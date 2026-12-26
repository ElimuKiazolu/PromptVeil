/**
 * The live run's report (pure rendering; the runner writes the files).
 * Merge rule (owner): a merge to main is allowed only when every Gating
 * check of ChatGPT and claude.ai passed; a memory-dependent check reported
 * "not run: memory unavailable" is covered by its local harness check and
 * does not block. Gemini's Gating checks decide only whether Gemini may
 * ship. Watch checks never block. A verdict needs evidence: a run that
 * ended early, a site with no results, or a Gating check of the full list
 * without a result blocks (a filtered run never allows a merge).
 */
import type { Leak } from './audit.ts';
import { redact } from './redact.ts';
import type { CheckResult, SiteId } from './types.ts';

export interface RunSummary {
  readonly started: string;
  readonly finished: string;
  readonly build: string;
  readonly sites: readonly SiteId[];
  /** Messages sent per site. */
  readonly messages: Readonly<Partial<Record<SiteId, number>>>;
  /** Sites stopped and why. */
  readonly stopped: Readonly<Partial<Record<SiteId, string>>>;
  readonly results: readonly CheckResult[];
  readonly leaks: readonly Leak[];
  readonly requests: number;
  /** Observations that are not checks (e.g. strict blocks seen). */
  readonly notes: readonly string[];
  /** Every Gating check of the full run, whatever the filters. */
  readonly expected: readonly { readonly site: SiteId; readonly id: string }[];
  /** Why the run ended before its checks finished, else null. */
  readonly error: string | null;
  /** Security checks the sites showed, answered by a person or not. */
  readonly challenges: readonly {
    readonly site: SiteId | null;
    readonly solved: boolean;
    readonly seconds: number;
  }[];
}

/** Reasons for a not-run that do not block a merge. */
export const NON_BLOCKING_NOT_RUN = 'memory unavailable';

const MERGE_SITES: readonly SiteId[] = ['chatgpt', 'claude'];

export interface Verdict {
  readonly allowed: boolean;
  readonly why: readonly string[];
}

const blocks = (result: CheckResult): boolean =>
  result.klass === 'gating' &&
  result.status !== 'pass' &&
  !(
    result.status === 'not-run' && result.note.startsWith(NON_BLOCKING_NOT_RUN)
  );

/** What is missing for `site`: no results at all, or Gating checks. */
function missing(run: RunSummary, site: SiteId): string[] {
  const ran = new Set(
    run.results.filter((r) => r.site === site).map((r) => r.id),
  );
  if (ran.size === 0) return [`${site}: no checks ran`];
  return run.expected
    .filter((check) => check.site === site && !ran.has(check.id))
    .map((check) => `${site} ${check.id}: no result`);
}

/** Whether this run allows a merge to main, and what blocks it. */
export function mergeVerdict(run: RunSummary): Verdict {
  const why: string[] = [];
  if (run.error !== null) why.push(`run ended early: ${run.error}`);
  for (const site of MERGE_SITES) {
    if (!run.sites.includes(site)) {
      why.push(`${site} not in this run`);
      continue;
    }
    const stopped = run.stopped[site];
    if (stopped !== undefined) why.push(`${site} stopped: ${stopped}`);
    why.push(...missing(run, site));
  }
  for (const result of run.results) {
    if (MERGE_SITES.includes(result.site) && blocks(result)) {
      why.push(`${result.site} ${result.id}: ${result.status}`);
    }
  }
  for (const leak of run.leaks) {
    why.push(`leak in ${leak.where} (${leak.check || 'before checks'})`);
  }
  return { allowed: why.length === 0, why };
}

/** Whether this run allows shipping Gemini (its Gating checks all passed). */
export function geminiVerdict(run: RunSummary): Verdict {
  const why: string[] = [];
  if (run.error !== null) why.push(`run ended early: ${run.error}`);
  if (!run.sites.includes('gemini'))
    return { allowed: false, why: [...why, 'gemini not in this run'] };
  const stopped = run.stopped.gemini;
  if (stopped !== undefined) why.push(`gemini stopped: ${stopped}`);
  why.push(...missing(run, 'gemini'));
  for (const result of run.results) {
    if (result.site === 'gemini' && blocks(result)) {
      why.push(`gemini ${result.id}: ${result.status}`);
    }
  }
  for (const leak of run.leaks) {
    if (leak.where.includes('google.com')) why.push(`leak in ${leak.where}`);
  }
  return { allowed: why.length === 0, why };
}

const cell = (text: string): string =>
  redact(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** The report as Markdown, every free text redacted. */
export function renderReport(run: RunSummary): string {
  const merge = mergeVerdict(run);
  const gemini = geminiVerdict(run);
  const lines: string[] = [
    `# Live run ${run.started}`,
    '',
    `**Merge to main: ${merge.allowed ? 'allowed' : 'not allowed'}**${merge.allowed ? '' : ` (${merge.why.map(cell).join('; ')})`}`,
    '',
    `**Ship Gemini: ${gemini.allowed ? 'allowed' : 'not allowed'}**${gemini.allowed ? '' : ` (${gemini.why.map(cell).join('; ')})`}`,
    '',
    `Build ${cell(run.build)} · finished ${run.finished} · ${run.requests.toString()} requests captured · audit: ${run.leaks.length === 0 ? 'clean' : `${run.leaks.length.toString()} leak(s)`}`,
    '',
    `Messages: ${run.sites.map((site) => `${site} ${(run.messages[site] ?? 0).toString()}`).join(', ')}`,
  ];
  if (run.error !== null) {
    lines.push('', `Run ended early: ${cell(run.error)}`);
  }
  const met = run.sites.map((site) => {
    const seen = run.challenges.filter((event) => event.site === site);
    if (seen.length === 0) return `${site} none`;
    return `${site} ${seen.map((event) => (event.solved ? `solved by hand after ${event.seconds.toString()} s` : `not solved within ${event.seconds.toString()} s`)).join(', ')}`;
  });
  lines.push('', `Security checks: ${met.join('; ')}`);
  const stopped = Object.entries(run.stopped);
  if (stopped.length > 0) {
    lines.push(
      '',
      `Stopped: ${stopped.map(([site, why]) => `${site} (${cell(why)})`).join(', ')}`,
    );
  }
  lines.push(
    '',
    '| Site | Check | Class | Status | ms | Note |',
    '| --- | --- | --- | --- | ---: | --- |',
  );
  for (const r of run.results) {
    lines.push(
      `| ${r.site} | ${r.id} | ${r.klass === 'gating' ? 'Gating' : 'Watch'} | ${r.status} | ${Math.round(r.ms).toString()} | ${cell(r.note)}${r.screenshot === null ? '' : ` ([screenshot](${r.screenshot}))`} |`,
    );
  }
  if (run.leaks.length > 0) {
    lines.push('', '## Leaks', '');
    for (const leak of run.leaks) {
      lines.push(
        `- ${cell(leak.check || '(before checks)')}: ${cell(leak.value)} in ${leak.method} ${cell(leak.where)} (keys ${cell(leak.keys.join(', ') || '-')})`,
      );
    }
  }
  if (run.notes.length > 0) {
    lines.push('', '## Observations', '');
    for (const note of run.notes) lines.push(`- ${cell(note)}`);
  }
  const withLogs = run.results.filter((r) => r.logs.length > 0);
  if (withLogs.length > 0) lines.push('', '## Dev-log lines');
  for (const r of withLogs) {
    lines.push('', `### ${r.site} ${r.id} (${r.status})`, '', '```');
    for (const line of r.logs) lines.push(redact(line));
    lines.push('```');
  }
  return `${lines.join('\n')}\n`;
}
