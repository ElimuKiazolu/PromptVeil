/**
 * Settings kept in chrome.storage.local: shape and defaults only. Reading,
 * writing and migrating them belongs to the settings store.
 */
import { NER_MODEL } from './ner-model.ts';
import type { CountryCode } from './country.ts';
import type { EntityType, NationalIdSubtype } from './entities.ts';

export type SiteId = 'chatgpt' | 'gemini' | 'claude';

/**
 * When the Review panel opens by itself: 'auto' for "possible" values
 * only, 'review' before every send with a masked value, 'off' never
 * (possible values are then masked without asking).
 */
export type Mode = 'auto' | 'review' | 'off';

/**
 * FB-1 per-type policy: mask every value (default), only the values on the
 * user's always-mask list, every value except those on the never-mask
 * list, or none (nothing masked, blocked or noticed for the type).
 */
export type TypePolicyMode = 'all' | 'only' | 'except' | 'off';

/** A built-in type, or a country's national ID format. */
export type PolicyTarget =
  | Exclude<
      EntityType,
      'NATIONAL_ID' | 'DATE' | 'PASSPORT' | 'POSTCODE' | 'CUSTOM' | 'CONCEPT'
    >
  | `NATIONAL_ID:${NationalIdSubtype}`;

/**
 * A work profile (FB-1.3): its own per-type policies; its custom terms,
 * value lists and own stand-ins are the rules saved with its id.
 */
export interface WorkProfile {
  /** Lower-case letters, digits and hyphens; never 'personal'. */
  id: string;
  name: string;
  typePolicies: Partial<Record<PolicyTarget, TypePolicyMode>>;
}

/** The default profile's id. */
export const PERSONAL = 'personal';

/** When the name model loads: first composer focus, or when a chat opens. */
export type StartupBehaviour = 'on-focus' | 'on-open';

export interface Settings {
  /** Global switch. */
  enabled: boolean;
  /** Epoch ms; null when not paused. */
  pausedUntil: number | null;
  sites: Record<SiteId, { enabled: boolean }>;
  /** Epoch ms until which a site is paused (popup "pause for N minutes"). */
  sitePausedUntil: Partial<Record<SiteId, number>>;
  mode: Mode;
  /**
   * Per-type policy of the Personal profile (the default); a type without
   * an entry masks everything.
   */
  typePolicies: Partial<Record<PolicyTarget, TypePolicyMode>>;
  /** Work profiles (FB-1.3) besides Personal, each with its own policies. */
  profiles: WorkProfile[];
  /** The profile each site uses; absent: Personal. */
  siteProfiles: Partial<Record<SiteId, string>>;
  /** Set at onboarding; decide stand-in formats and which regions are tried first. */
  homeRegions: readonly CountryCode[];
  /** The region a phone number without +country is read in first; null: the home regions. */
  phoneRegion: CountryCode | null;
  /** Country ID pack on/off. A country without an entry is on (every pack runs by default). */
  idPacks: Partial<Record<CountryCode, boolean>>;
  /** NER confidence below which an item is only shown as "possible". */
  nerThreshold: number;
  /** Keep the city (and country) of an address unchanged in its stand-in. */
  keepCity: boolean;
  /**
   * Leave well-known public people and organisations unmasked (bundled
   * list), unless the text says the person is private or the name was
   * masked earlier in the conversation.
   */
  keepPublicNames: boolean;
  /** Mask private, loopback and other local IP addresses too (TR §4.2). */
  maskPrivateIps: boolean;
  riskMeter: { enabled: boolean; confirmOnHigh: boolean };
  /** Days before unused conversation mappings are deleted; 0 keeps them forever. */
  retentionDays: number;
  restoreTooltips: boolean;
  /** In-page notices for stopped writes (blocking happens either way). */
  notices: boolean;
  startup: StartupBehaviour;
  onboardingDone: boolean;
}

/**
 * Defaults for a fresh install. Deeply read-only: copy before changing.
 * `homeRegions` starts empty and is filled from the browser locale when
 * settings are first created, then confirmed at onboarding.
 */
export const DEFAULT_SETTINGS = {
  enabled: true,
  pausedUntil: null,
  sites: {
    chatgpt: { enabled: true },
    gemini: { enabled: true },
    claude: { enabled: true },
  },
  sitePausedUntil: {},
  // 'review' opens the Review panel before every send with masked values;
  // off by default (owner, P9.2).
  mode: 'auto',
  typePolicies: {},
  profiles: [],
  siteProfiles: {},
  homeRegions: [],
  phoneRegion: null,
  idPacks: {
    US: true,
    GB: true,
    CA: true,
    BR: true,
    IN: true,
    CN: true,
    SG: true,
    ZA: true,
    ES: true,
    IT: true,
    FR: true,
    DE: true,
  },
  nerThreshold: NER_MODEL.threshold,
  keepCity: true,
  keepPublicNames: true,
  maskPrivateIps: false,
  riskMeter: { enabled: true, confirmOnHigh: true },
  retentionDays: 30,
  restoreTooltips: true,
  notices: true,
  startup: 'on-focus',
  onboardingDone: false,
} as const satisfies Settings;
