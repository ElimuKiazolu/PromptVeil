/**
 * The settings the content script uses (the send pipeline, the request
 * net, the restorer, notices), from the settings store's one reading of
 * chrome.storage.local (src/shared/settings-store.ts), kept current when
 * they change. A read that fails falls back to the defaults: they switch
 * every type and pack on, so a storage failure only ever means masking
 * more.
 */
import { MASKABLE_TYPES } from '@/src/core/pipeline.ts';
import type { CountryCode } from '@/src/shared/country.ts';
import { devlog } from '@/src/shared/devlog.ts';
import {
  NATIONAL_ID_SUBTYPES,
  type EntityType,
} from '@/src/shared/entities.ts';
import type {
  Settings,
  SiteId,
  StartupBehaviour,
} from '@/src/shared/settings.ts';
import {
  activeProfile,
  isPaused,
  parseSettings,
  pauseEnds,
  profilePolicies,
  SETTING_KEYS,
} from '@/src/shared/settings-store.ts';

export interface PipelineSettings {
  /** Every setting, as the store reads them. */
  readonly all: Settings;
  /** The work profile this site uses (FB-1.3), Personal by default. */
  readonly profile: { readonly id: string; readonly name: string };
  /** That profile's per-type policies (what the pipeline and net follow). */
  readonly policies: Settings['typePolicies'];
  /** Types detected and masked: a policy other than off, with a generator. */
  readonly entityTypes: ReadonlySet<EntityType>;
  readonly idPacks: Readonly<Partial<Record<CountryCode, boolean>>>;
  /** The phone region first, then the home regions (empty until set). */
  readonly homeRegions: readonly CountryCode[];
  /** ADDRESS stand-ins keep the city. */
  readonly keepCity: boolean;
  /** Private and other local IP addresses are masked too. */
  readonly maskPrivateIps: boolean;
  /** NER spans scoring at least this are confirmed (TR-N6). */
  readonly nerThreshold: number;
  /** Well-known public names stay unmasked. */
  readonly keepPublicNames: boolean;
  /** Tooltips on restored values (settings.restoreTooltips). */
  readonly restoreTooltips: boolean;
  /** The Review panel before every send with masked values (mode 'review'). */
  readonly reviewEverySend: boolean;
  /** The panel never opens by itself (mode 'off'). */
  readonly reviewOff: boolean;
  /** In-page notices for stopped writes. */
  readonly notices: boolean;
  readonly startup: StartupBehaviour;
}

/**
 * True when the user switched PromptVeil off, paused it (everywhere or for
 * this site) or switched this site off: sends go out as typed and the
 * request net stands down.
 */
export function isPausedFor(
  settings: PipelineSettings,
  site: SiteId,
  now: number,
): boolean {
  return isPaused(settings.all, site, now);
}

/** When the pause that applies to `site` ends (null: none, or no end). */
export function pauseEndsFor(
  settings: PipelineSettings,
  site: SiteId,
  now: number,
): number | null {
  return pauseEnds(settings.all, site, now);
}

export interface SettingsStorageLike {
  get(keys: string[]): Promise<Record<string, unknown>>;
}

type ChangeListener = (
  changes: Record<string, { newValue?: unknown }>,
  areaName: string,
) => void;

export interface SettingsChangesLike {
  addListener(listener: ChangeListener): void;
  removeListener(listener: ChangeListener): void;
}

const KEYS = SETTING_KEYS;

/** The content script's settings from stored values (any version). */
export function parsePipelineSettings(
  stored: Readonly<Record<string, unknown>>,
  site: SiteId = 'chatgpt',
): PipelineSettings {
  const all = parseSettings(stored);
  const profile = activeProfile(all, site);
  const policies = profilePolicies(all, profile.id);
  const off = (target: string): boolean =>
    (policies as Readonly<Record<string, string>>)[target] === 'off';
  const entityTypes = new Set(
    [...MASKABLE_TYPES].filter((type) =>
      type === 'NATIONAL_ID'
        ? NATIONAL_ID_SUBTYPES.some((subtype) => !off(`NATIONAL_ID:${subtype}`))
        : !off(type),
    ),
  );
  return {
    all,
    profile,
    policies,
    entityTypes,
    idPacks: all.idPacks,
    homeRegions:
      all.phoneRegion === null
        ? all.homeRegions
        : [
            all.phoneRegion,
            ...all.homeRegions.filter((region) => region !== all.phoneRegion),
          ],
    keepCity: all.keepCity,
    maskPrivateIps: all.maskPrivateIps,
    nerThreshold: all.nerThreshold,
    keepPublicNames: all.keepPublicNames,
    restoreTooltips: all.restoreTooltips,
    reviewEverySend: all.mode === 'review',
    reviewOff: all.mode === 'off',
    notices: all.notices,
    startup: all.startup,
  };
}

export const DEFAULT_PIPELINE_SETTINGS: PipelineSettings =
  parsePipelineSettings({});

export interface SettingsWatcher {
  /** The settings once read (defaults if the read failed). */
  ready(): Promise<PipelineSettings>;
  /** Called with the new settings after every change. */
  subscribe(listener: (settings: PipelineSettings) => void): () => void;
  dispose(): void;
}

export function watchSettings(
  area: SettingsStorageLike,
  changes: SettingsChangesLike,
  /** The site whose profile applies. */
  site: SiteId = 'chatgpt',
): SettingsWatcher {
  let stored: Record<string, unknown> = {};
  let isLoaded = false;
  /** Changes seen while the first read runs: newer than what it returns. */
  const early: [string, unknown][] = [];
  const listeners = new Set<(settings: PipelineSettings) => void>();

  const apply = (key: string, value: unknown): void => {
    const rest = Object.fromEntries(
      Object.entries(stored).filter(([name]) => name !== key),
    );
    stored = value === undefined ? rest : { ...rest, [key]: value };
  };

  const loaded = area.get([...KEYS]).then(
    (values) => {
      stored = { ...values };
      for (const [key, value] of early.splice(0)) apply(key, value);
      isLoaded = true;
      devlog('settings.loaded');
      return parsePipelineSettings(stored, site);
    },
    (error: unknown) => {
      isLoaded = true;
      devlog('settings.failed', { error });
      return DEFAULT_PIPELINE_SETTINGS;
    },
  );

  const onChange: ChangeListener = (changed, areaName) => {
    if (areaName !== 'local') return;
    let relevant = false;
    for (const key of KEYS) {
      const change = changed[key];
      if (change === undefined) continue;
      relevant = true;
      if (isLoaded) apply(key, change.newValue);
      else early.push([key, change.newValue]);
    }
    if (!relevant || !isLoaded) return;
    const settings = parsePipelineSettings(stored, site);
    for (const listener of listeners) listener(settings);
  };
  changes.addListener(onChange);

  return {
    ready: () => loaded,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      changes.removeListener(onChange);
      listeners.clear();
    },
  };
}

/** Home regions from settings, else from the browser's languages. */
export function effectiveHomeRegions(
  settings: PipelineSettings,
  languageRegions: readonly CountryCode[],
): readonly CountryCode[] {
  return settings.homeRegions.length > 0
    ? settings.homeRegions
    : languageRegions;
}
