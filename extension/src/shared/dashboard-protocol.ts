/**
 * The web dashboard's messages (P16): the project website's dashboard page
 * (DASHBOARD_ORIGIN, DASHBOARD_PATH) asks the extension for its status, a
 * summary of the privacy log and an overview of the settings, through
 * externally_connectable (manifest: that origin only).
 *
 * Read-only by design: no request changes a setting, a rule or stored
 * data, so the page cannot weaken protection. The one action, opening the
 * options page, only shows the extension's own page. Answers hold counts,
 * entity type names, site names and setting values, never a real value, a
 * stand-in, a conversation ID, a profile or rule name or an exact time of
 * use (the log summary is by day).
 *
 * Requests are exactly {v: 1, type} with a known type; anything else is a
 * bad request.
 */
import type { EntityType } from './entities.ts';
import type { Mode, PolicyTarget, SiteId, TypePolicyMode } from './settings.ts';

export const DASHBOARD_ORIGIN = 'https://elimukiazolu.github.io';
export const DASHBOARD_PATH = '/PromptVeil/dashboard.html';
/** The manifest's externally_connectable pattern (the origin only). */
export const DASHBOARD_MATCH = `${DASHBOARD_ORIGIN}/*`;
export const DASHBOARD_VERSION = 1;

export const DASHBOARD_REQUESTS = [
  'status',
  'log-summary',
  'settings',
  'open-options',
] as const;
export type DashboardRequestType = (typeof DASHBOARD_REQUESTS)[number];

export interface DashboardRequest {
  readonly v: typeof DASHBOARD_VERSION;
  readonly type: DashboardRequestType;
}

/** The request, or null unless it is exactly {v: 1, type: <known>}. */
export function parseDashboardRequest(value: unknown): DashboardRequest | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) return null;
  const keys = Object.keys(value);
  if (keys.length !== 2 || !keys.includes('v') || !keys.includes('type')) {
    return null;
  }
  const { v, type } = value as Record<string, unknown>;
  if (v !== DASHBOARD_VERSION) return null;
  if (!(DASHBOARD_REQUESTS as readonly unknown[]).includes(type)) return null;
  return { v: DASHBOARD_VERSION, type: type as DashboardRequestType };
}

export interface SiteStatus {
  readonly id: SiteId;
  readonly name: string;
  /** The switch for this site in the settings. */
  readonly enabled: boolean;
  /** Not protecting now: off, or paused (globally or for this site). */
  readonly paused: boolean;
  /** Epoch ms the current pause ends; null when not paused for a time. */
  readonly pauseEnds: number | null;
}

export interface DashboardStatus {
  readonly version: string;
  readonly enabled: boolean;
  /** The sites this build runs on. */
  readonly sites: readonly SiteStatus[];
}

/** One day of the log (device time), by action. */
export interface LogDay {
  /** YYYY-MM-DD. */
  readonly day: string;
  /** Values masked. */
  readonly masked: number;
  /** Values restored in replies. */
  readonly restored: number;
  /** Sends or writes stopped. */
  readonly blocked: number;
  /** Values the user sent as written. */
  readonly released: number;
  /** Sends the user cancelled in the Review panel. */
  readonly cancelled: number;
  /** Files uploaded after their warning (1.0.2). */
  readonly uploaded: number;
}

export interface LogSummary {
  /** Days covered, oldest first (the last is today). */
  readonly days: readonly LogDay[];
  /** Values masked in those days, by type. */
  readonly maskedByType: Partial<Record<EntityType, number>>;
  /** Values masked in those days, by site. */
  readonly maskedBySite: Partial<Record<SiteId, number>>;
  /** Masked sends by the risk meter's level. */
  readonly risk: {
    readonly low: number;
    readonly medium: number;
    readonly high: number;
  };
}

export interface SettingsOverview {
  readonly mode: Mode;
  /** Days before unused stand-ins are deleted; 0 keeps them. */
  readonly retentionDays: number;
  readonly riskMeter: {
    readonly enabled: boolean;
    readonly confirmOnHigh: boolean;
  };
  readonly restoreTooltips: boolean;
  readonly notices: boolean;
  readonly keepPublicNames: boolean;
  readonly keepCity: boolean;
  readonly maskPrivateIps: boolean;
  /** Country codes, as set at onboarding. */
  readonly homeRegions: readonly string[];
  /**
   * The default profile's per-type policies that differ from "mask every
   * value" (a type or a country's ID format, and its mode).
   */
  readonly policies: readonly {
    readonly target: PolicyTarget;
    readonly mode: Exclude<TypePolicyMode, 'all'>;
  }[];
  /** Work profiles besides the default (a count; names are not shared). */
  readonly workProfiles: number;
  /** Sites that use a work profile. */
  readonly sitesOnWorkProfile: readonly SiteId[];
}

export type DashboardError =
  'bad-request' | 'forbidden' | 'busy' | 'unavailable';

export type DashboardResponse =
  | {
      readonly v: 1;
      readonly ok: true;
      readonly type: 'status';
      readonly data: DashboardStatus;
    }
  | {
      readonly v: 1;
      readonly ok: true;
      readonly type: 'log-summary';
      readonly data: LogSummary;
    }
  | {
      readonly v: 1;
      readonly ok: true;
      readonly type: 'settings';
      readonly data: SettingsOverview;
    }
  | {
      readonly v: 1;
      readonly ok: true;
      readonly type: 'open-options';
      readonly data: null;
    }
  | { readonly v: 1; readonly ok: false; readonly error: DashboardError };
