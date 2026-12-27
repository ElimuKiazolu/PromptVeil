/**
 * The settings store (P10): the one reading of chrome.storage.local that
 * every context uses (the content scripts' pipeline, request net, restorer
 * and notices; the service worker; the popup and options page), so they
 * never disagree. One key per field, plus `settingsVersion`. Every field is
 * validated and falls back to its default; a stored value that does not
 * validate never weakens protection (the defaults mask everything).
 *
 * Pages cannot read or write extension storage; only extension pages write
 * it (after a user action), and content scripts only read it.
 *
 * Versions: 1 (P0–P9: entityTypes on/off per type) → 2 (P10: per-type
 * policies, notices, start-up, phone region, per-site pauses; entityTypes
 * folded into typePolicies and removed).
 */
import { isCountryCode, type CountryCode } from './country.ts';
import {
  NATIONAL_ID_SUBTYPES,
  type EntitySubtype,
  type EntityType,
  type NationalIdSubtype,
} from './entities.ts';
import {
  DEFAULT_SETTINGS,
  type Mode,
  type Settings,
  type SiteId,
  type StartupBehaviour,
  type TypePolicyMode,
  type PolicyTarget,
} from './settings.ts';

export const SETTINGS_VERSION = 2;
export const VERSION_KEY = 'settingsVersion';

export const SITE_IDS: readonly SiteId[] = ['chatgpt', 'claude', 'gemini'];

/** The types a policy can be set for (built-in types with stand-ins). */
export const POLICY_TYPES = [
  'PERSON',
  'ORG',
  'ADDRESS',
  'EMAIL',
  'PHONE',
  'CARD',
  'BANK',
  'SECRET',
  'IP',
  'CRYPTO',
  'DOB',
] as const satisfies readonly EntityType[];

export const POLICY_TARGETS: readonly PolicyTarget[] = [
  ...POLICY_TYPES,
  ...NATIONAL_ID_SUBTYPES.map(
    (subtype): PolicyTarget => `NATIONAL_ID:${subtype}`,
  ),
];

const MODES: readonly TypePolicyMode[] = ['all', 'only', 'except', 'off'];

/** The policy key of a value's type (national IDs per country format). */
export function policyTargetOf(
  type: EntityType,
  subtype: EntitySubtype | null,
): PolicyTarget | null {
  if (type === 'NATIONAL_ID') {
    return subtype !== null &&
      (NATIONAL_ID_SUBTYPES as readonly string[]).includes(subtype)
      ? `NATIONAL_ID:${subtype as NationalIdSubtype}`
      : null;
  }
  return (POLICY_TYPES as readonly string[]).includes(type)
    ? (type as PolicyTarget)
    : null;
}

/** A type's mode: 'all' unless set (a national ID without a subtype: all). */
export function policyModeOf(
  settings: Pick<Settings, 'typePolicies'>,
  type: EntityType,
  subtype: EntitySubtype | null,
): TypePolicyMode {
  const target = policyTargetOf(type, subtype);
  return target === null ? 'all' : (settings.typePolicies[target] ?? 'all');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function typePolicies(
  value: unknown,
  legacy: unknown,
): Partial<Record<PolicyTarget, TypePolicyMode>> {
  const out: Partial<Record<PolicyTarget, TypePolicyMode>> = {};
  // Version 1: a type switched off in entityTypes is off.
  if (isRecord(legacy)) {
    for (const type of POLICY_TYPES) {
      if (legacy[type] === false) out[type] = 'off';
    }
    if (legacy.NATIONAL_ID === false) {
      for (const subtype of NATIONAL_ID_SUBTYPES) {
        out[`NATIONAL_ID:${subtype}`] = 'off';
      }
    }
  }
  if (!isRecord(value)) return out;
  for (const target of POLICY_TARGETS) {
    const mode = value[target];
    if (
      typeof mode === 'string' &&
      (MODES as readonly string[]).includes(mode)
    ) {
      out[target] = mode as TypePolicyMode;
    }
  }
  return out;
}

function idPacks(value: unknown): Partial<Record<CountryCode, boolean>> {
  if (!isRecord(value)) return { ...DEFAULT_SETTINGS.idPacks };
  const out: Partial<Record<CountryCode, boolean>> = {};
  for (const [country, on] of Object.entries(value)) {
    if (isCountryCode(country) && typeof on === 'boolean') out[country] = on;
  }
  return out;
}

function regions(value: unknown): CountryCode[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (entry): entry is CountryCode =>
          typeof entry === 'string' && isCountryCode(entry),
      ),
    ),
  ];
}

function sites(value: unknown): Record<SiteId, { enabled: boolean }> {
  const out = {
    chatgpt: { enabled: true },
    claude: { enabled: true },
    gemini: { enabled: true },
  };
  if (!isRecord(value)) return out;
  for (const site of SITE_IDS) {
    const entry = value[site];
    // Only an explicit false switches a site off.
    if (isRecord(entry) && entry.enabled === false) {
      out[site] = { enabled: false };
    }
  }
  return out;
}

function sitePauses(value: unknown): Partial<Record<SiteId, number>> {
  const out: Partial<Record<SiteId, number>> = {};
  if (!isRecord(value)) return out;
  for (const site of SITE_IDS) {
    const until = value[site];
    if (typeof until === 'number' && Number.isFinite(until)) out[site] = until;
  }
  return out;
}

function wholeIn(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
    ? value
    : null;
}

/** Every setting from stored values (any version), validated with defaults. */
export function parseSettings(
  stored: Readonly<Record<string, unknown>>,
): Settings {
  const d = DEFAULT_SETTINGS;
  const mode: Mode =
    stored.mode === 'review' || stored.mode === 'off' || stored.mode === 'auto'
      ? stored.mode
      : d.mode;
  const startup: StartupBehaviour =
    stored.startup === 'on-open' || stored.startup === 'on-focus'
      ? stored.startup
      : d.startup;
  const risk = isRecord(stored.riskMeter) ? stored.riskMeter : {};
  return {
    // Only an explicit false switches PromptVeil off.
    enabled: stored.enabled !== false,
    pausedUntil:
      typeof stored.pausedUntil === 'number' &&
      Number.isFinite(stored.pausedUntil)
        ? stored.pausedUntil
        : null,
    sites: sites(stored.sites),
    sitePausedUntil: sitePauses(stored.sitePausedUntil),
    mode,
    typePolicies: typePolicies(stored.typePolicies, stored.entityTypes),
    homeRegions: regions(stored.homeRegions),
    phoneRegion:
      typeof stored.phoneRegion === 'string' &&
      isCountryCode(stored.phoneRegion)
        ? stored.phoneRegion
        : null,
    idPacks: idPacks(stored.idPacks),
    nerThreshold:
      typeof stored.nerThreshold === 'number' &&
      stored.nerThreshold >= 0 &&
      stored.nerThreshold <= 1
        ? stored.nerThreshold
        : d.nerThreshold,
    keepCity: bool(stored.keepCity, d.keepCity),
    keepPublicNames: bool(stored.keepPublicNames, d.keepPublicNames),
    maskPrivateIps: bool(stored.maskPrivateIps, d.maskPrivateIps),
    riskMeter: {
      enabled: bool(risk.enabled, d.riskMeter.enabled),
      confirmOnHigh: bool(risk.confirmOnHigh, d.riskMeter.confirmOnHigh),
    },
    retentionDays: wholeIn(stored.retentionDays, 0, 36_500) ?? d.retentionDays,
    restoreTooltips: bool(stored.restoreTooltips, d.restoreTooltips),
    notices: bool(stored.notices, d.notices),
    startup,
    onboardingDone: bool(stored.onboardingDone, d.onboardingDone),
  };
}

/** Every key the store reads (for storage.get and change listeners). */
export const SETTING_KEYS: readonly string[] = [
  ...Object.keys(DEFAULT_SETTINGS),
  'entityTypes',
  VERSION_KEY,
];

/**
 * What a stored layout needs to reach the current version: keys to write
 * and keys to remove (null when it is current).
 */
export function migration(
  stored: Readonly<Record<string, unknown>>,
): { set: Record<string, unknown>; remove: string[] } | null {
  const version = wholeIn(stored[VERSION_KEY], 0, 1_000) ?? 1;
  if (version >= SETTINGS_VERSION) return null;
  const set: Record<string, unknown> = { [VERSION_KEY]: SETTINGS_VERSION };
  const remove: string[] = [];
  if (version < 2) {
    // entityTypes → typePolicies (a type off stays off).
    if ('entityTypes' in stored) {
      set.typePolicies = typePolicies(stored.typePolicies, stored.entityTypes);
      remove.push('entityTypes');
    }
  }
  return { set, remove };
}

export interface StorageAreaLike {
  get(keys: string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
}

/** Brings stored settings to the current version (service worker, start). */
export async function migrateSettings(area: StorageAreaLike): Promise<boolean> {
  const stored = await area.get(null);
  const steps = migration(stored);
  if (steps === null) return false;
  await area.set(steps.set);
  if (steps.remove.length > 0) await area.remove(steps.remove);
  return true;
}

/** Thrown for a settings change that does not validate (nothing written). */
export class SettingsError extends Error {
  constructor(field: string) {
    super(`invalid setting: ${field}`);
    this.name = 'SettingsError';
  }
}

/**
 * Validates a change from the popup or options page: every field must come
 * back unchanged from the parser, so nothing invalid is stored.
 */
export function validChange(change: Partial<Settings>): Partial<Settings> {
  const parsed = parseSettings({ ...DEFAULT_SETTINGS, ...change });
  for (const [field, value] of Object.entries(change)) {
    const back = (parsed as unknown as Record<string, unknown>)[field];
    if (JSON.stringify(back) !== JSON.stringify(value)) {
      throw new SettingsError(field);
    }
  }
  return change;
}

/** Writes a validated change (extension pages only). */
export async function writeSettings(
  area: Pick<StorageAreaLike, 'set'>,
  change: Partial<Settings>,
): Promise<void> {
  await area.set({ ...validChange(change), [VERSION_KEY]: SETTINGS_VERSION });
}

/** True when the user paused or switched off PromptVeil for `site`. */
export function isPaused(
  settings: Settings,
  site: SiteId,
  now: number,
): boolean {
  if (!settings.enabled || !settings.sites[site].enabled) return true;
  if (settings.pausedUntil !== null && settings.pausedUntil > now) return true;
  const until = settings.sitePausedUntil[site];
  return until !== undefined && until > now;
}

/** The earliest end of a pause that applies to `site`, if any. */
export function pauseEnds(
  settings: Settings,
  site: SiteId,
  now: number,
): number | null {
  const ends = [
    settings.pausedUntil,
    settings.sitePausedUntil[site] ?? null,
  ].filter((end): end is number => end !== null && end > now);
  return ends.length === 0 ? null : Math.min(...ends);
}
