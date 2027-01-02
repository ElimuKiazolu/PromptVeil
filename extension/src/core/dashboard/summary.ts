/**
 * What the web dashboard is shown (P16; src/shared/dashboard-protocol.ts):
 * the privacy log by day, type, site and risk level, and an overview of
 * the settings. Counts and names of types, sites and settings only: the
 * log's stand-ins, conversation IDs, profile names and times never leave
 * these functions.
 */
import type {
  LogDay,
  LogSummary,
  SettingsOverview,
  SiteStatus,
} from '@/src/shared/dashboard-protocol.ts';
import { isEntityType, type EntityType } from '@/src/shared/entities.ts';
import type {
  PolicyTarget,
  Settings,
  SiteId,
  TypePolicyMode,
} from '@/src/shared/settings.ts';
import type { LogEntry } from '../vault/log.ts';

/** Days the log summary covers, today included. */
export const SUMMARY_DAYS = 30;

const SITE_IDS: readonly SiteId[] = ['chatgpt', 'claude', 'gemini'];
const isSiteId = (value: string): value is SiteId =>
  (SITE_IDS as readonly string[]).includes(value);

/** YYYY-MM-DD of a device-time day. */
function dayKey(date: Date): string {
  const pad = (n: number): string => n.toString().padStart(2, '0');
  return `${date.getFullYear().toString()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Midnight (device time) `back` days before the day of `now`. */
function dayStart(now: number, back: number): Date {
  const day = new Date(now);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() - back);
}

/** The earliest time the summary of `days` days ending today covers. */
export function summaryStart(now: number, days = SUMMARY_DAYS): number {
  return dayStart(now, days - 1).getTime();
}

const total = (counts: LogEntry['counts']): number =>
  Object.values(counts).reduce((sum, n) => sum + n, 0);

/** The log rows of the last `days` days, summarised. */
export function summariseLog(
  rows: readonly LogEntry[],
  now: number,
  days = SUMMARY_DAYS,
): LogSummary {
  const byDay = new Map<string, { -readonly [K in keyof LogDay]: LogDay[K] }>();
  for (let back = days - 1; back >= 0; back -= 1) {
    const day = dayKey(dayStart(now, back));
    byDay.set(day, {
      day,
      masked: 0,
      restored: 0,
      blocked: 0,
      released: 0,
      cancelled: 0,
      uploaded: 0,
    });
  }
  const maskedByType: Partial<Record<EntityType, number>> = {};
  const maskedBySite: Partial<Record<SiteId, number>> = {};
  const risk = { low: 0, medium: 0, high: 0 };
  const start = summaryStart(now, days);
  for (const row of rows) {
    if (row.timestamp < start || row.timestamp > now) continue;
    const day = byDay.get(dayKey(new Date(row.timestamp)));
    if (day === undefined) continue;
    switch (row.action) {
      case 'masked': {
        day.masked += total(row.counts);
        for (const [type, n] of Object.entries(row.counts)) {
          if (isEntityType(type)) {
            maskedByType[type] = (maskedByType[type] ?? 0) + n;
          }
        }
        if (isSiteId(row.site)) {
          maskedBySite[row.site] =
            (maskedBySite[row.site] ?? 0) + total(row.counts);
        }
        if (row.riskLevel !== null) risk[row.riskLevel] += 1;
        break;
      }
      case 'restored':
        day.restored += total(row.counts);
        break;
      case 'released':
        day.released += total(row.counts);
        break;
      case 'blocked':
        day.blocked += 1;
        break;
      case 'cancelled':
        day.cancelled += 1;
        break;
      case 'uploaded':
        day.uploaded += 1;
        break;
    }
  }
  return { days: [...byDay.values()], maskedByType, maskedBySite, risk };
}

/** The settings as the dashboard shows them (no names, no rules). */
export function settingsOverview(settings: Settings): SettingsOverview {
  const policies = (
    Object.entries(settings.typePolicies) as [
      PolicyTarget,
      TypePolicyMode | undefined,
    ][]
  )
    .filter(
      (entry): entry is [PolicyTarget, Exclude<TypePolicyMode, 'all'>] =>
        entry[1] !== undefined && entry[1] !== 'all',
    )
    .map(([target, mode]) => ({ target, mode }))
    .sort((a, b) => a.target.localeCompare(b.target));
  const profileIds = new Set(settings.profiles.map((profile) => profile.id));
  return {
    mode: settings.mode,
    retentionDays: settings.retentionDays,
    riskMeter: { ...settings.riskMeter },
    restoreTooltips: settings.restoreTooltips,
    notices: settings.notices,
    keepPublicNames: settings.keepPublicNames,
    keepCity: settings.keepCity,
    maskPrivateIps: settings.maskPrivateIps,
    homeRegions: [...settings.homeRegions],
    policies,
    workProfiles: settings.profiles.length,
    sitesOnWorkProfile: SITE_IDS.filter((site) => {
      const id = settings.siteProfiles[site];
      return id !== undefined && profileIds.has(id);
    }),
  };
}

/** Each site this build runs on, as the settings leave it now. */
export function siteStatuses(
  settings: Settings,
  sites: readonly { readonly id: SiteId; readonly name: string }[],
  now: number,
): SiteStatus[] {
  return sites.map(({ id, name }) => {
    const enabled = settings.sites[id].enabled;
    const ends = [settings.pausedUntil, settings.sitePausedUntil[id] ?? null]
      .filter((end): end is number => end !== null && end > now)
      .sort((a, b) => a - b);
    const pauseEnds = ends[0] ?? null;
    return {
      id,
      name,
      enabled,
      paused: !settings.enabled || !enabled || pauseEnds !== null,
      pauseEnds,
    };
  });
}
