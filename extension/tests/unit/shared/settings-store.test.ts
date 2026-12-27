import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@/src/shared/settings.ts';
import {
  activeProfile,
  isPaused,
  profilePolicies,
  weakerTypes,
  migrateSettings,
  migration,
  parseSettings,
  pauseEnds,
  policyModeOf,
  policyTargetOf,
  POLICY_TARGETS,
  SettingsError,
  SETTINGS_VERSION,
  validChange,
  writeSettings,
} from '@/src/shared/settings-store.ts';

describe('the settings store', () => {
  it('gives every setting its default when nothing is stored', () => {
    expect(parseSettings({})).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps protection on for values that do not validate', () => {
    const parsed = parseSettings({
      enabled: 'no',
      mode: 'sometimes',
      typePolicies: { EMAIL: 'never', PHONE: 'off', BOGUS: 'off' },
      sites: { claude: { enabled: 'false' } },
      retentionDays: -3,
      phoneRegion: 'ZZ',
      homeRegions: ['GB', 'GB', 'xx', 3],
      sitePausedUntil: { gemini: 'soon' },
    });
    expect(parsed.enabled).toBe(true);
    expect(parsed.mode).toBe('auto');
    expect(parsed.typePolicies).toEqual({ PHONE: 'off' });
    expect(parsed.sites.claude.enabled).toBe(true);
    expect(parsed.retentionDays).toBe(30);
    expect(parsed.phoneRegion).toBeNull();
    expect(parsed.homeRegions).toEqual(['GB']);
    expect(parsed.sitePausedUntil).toEqual({});
  });

  it('migrates version 1 (entityTypes) to per-type policies', async () => {
    const stored: Record<string, unknown> = {
      entityTypes: { PHONE: false, NATIONAL_ID: false, EMAIL: true },
      retentionDays: 7,
    };
    expect(migration(stored)).toEqual({
      set: {
        settingsVersion: SETTINGS_VERSION,
        typePolicies: expect.objectContaining({
          PHONE: 'off',
          'NATIONAL_ID:US_SSN': 'off',
          'NATIONAL_ID:DE_TAXID': 'off',
        }) as unknown,
      },
      remove: ['entityTypes'],
    });
    const area = {
      get: vi.fn(() => Promise.resolve(stored)),
      set: vi.fn((items: Record<string, unknown>) => {
        Object.assign(stored, items);
        return Promise.resolve();
      }),
      remove: vi.fn((keys: string[]) => {
        for (const key of keys) Reflect.deleteProperty(stored, key);
        return Promise.resolve();
      }),
    };
    expect(await migrateSettings(area)).toBe(true);
    expect(stored.entityTypes).toBeUndefined();
    expect(parseSettings(stored).typePolicies.PHONE).toBe('off');
    expect(parseSettings(stored).typePolicies.EMAIL).toBeUndefined();
    expect(stored.retentionDays).toBe(7);
    expect(await migrateSettings(area)).toBe(false);
  });

  it('reads a version 1 layout the same before it is migrated', () => {
    expect(
      parseSettings({ entityTypes: { CARD: false } }).typePolicies,
    ).toEqual({ CARD: 'off' });
  });

  it('refuses a change that does not validate, and writes valid ones', async () => {
    expect(() => validChange({ retentionDays: 1.5 })).toThrow(SettingsError);
    expect(() =>
      validChange({ typePolicies: { EMAIL: 'never' as 'off' } }),
    ).toThrow(SettingsError);
    const set = vi.fn(() => Promise.resolve());
    await writeSettings({ set }, { typePolicies: { EMAIL: 'only' } });
    expect(set).toHaveBeenCalledWith({
      typePolicies: { EMAIL: 'only' },
      settingsVersion: SETTINGS_VERSION,
    });
  });

  it('tells pauses: everywhere, per site, timed, switched off', () => {
    const base = parseSettings({});
    expect(isPaused(base, 'claude', 1_000)).toBe(false);
    const timed = parseSettings({ sitePausedUntil: { claude: 5_000 } });
    expect(isPaused(timed, 'claude', 1_000)).toBe(true);
    expect(isPaused(timed, 'chatgpt', 1_000)).toBe(false);
    expect(isPaused(timed, 'claude', 6_000)).toBe(false);
    expect(pauseEnds(timed, 'claude', 1_000)).toBe(5_000);
    expect(
      isPaused(
        parseSettings({ sites: { gemini: { enabled: false } } }),
        'gemini',
        0,
      ),
    ).toBe(true);
    expect(isPaused(parseSettings({ enabled: false }), 'chatgpt', 0)).toBe(
      true,
    );
  });

  it('names policy targets for every built-in type and national ID format', () => {
    expect(policyTargetOf('NATIONAL_ID', 'UK_NINO')).toBe(
      'NATIONAL_ID:UK_NINO',
    );
    expect(policyTargetOf('NATIONAL_ID', null)).toBeNull();
    expect(policyTargetOf('DATE', null)).toBeNull();
    expect(POLICY_TARGETS).toContain('EMAIL');
    expect(POLICY_TARGETS).toContain('NATIONAL_ID:BR_CPF');
    const settings = parseSettings({
      typePolicies: { 'NATIONAL_ID:UK_NINO': 'off' },
    });
    expect(policyModeOf(settings, 'NATIONAL_ID', 'UK_NINO')).toBe('off');
    expect(policyModeOf(settings, 'NATIONAL_ID', 'US_SSN')).toBe('all');
  });
});

describe('work profiles (FB-1.3)', () => {
  const work = {
    id: 'work-acme',
    name: 'Work: Acme',
    typePolicies: { EMAIL: 'off', PHONE: 'only' },
  } as const;

  it('reads profiles and per-site choices, dropping unknown ones', () => {
    const settings = parseSettings({
      profiles: [work, { id: 'Bad Id', name: 'x', typePolicies: {} }],
      siteProfiles: { chatgpt: 'work-acme', claude: 'missing' },
    });
    expect(settings.profiles.map((p) => p.id)).toEqual(['work-acme']);
    expect(activeProfile(settings, 'chatgpt')).toEqual({
      id: 'work-acme',
      name: 'Work: Acme',
    });
    expect(activeProfile(settings, 'claude')).toEqual({
      id: 'personal',
      name: 'Personal',
    });
  });

  it("gives each profile its own type policies (Personal's are typePolicies)", () => {
    const settings = parseSettings({
      profiles: [work],
      typePolicies: { CARD: 'off' },
    });
    expect(profilePolicies(settings, 'personal')).toEqual({ CARD: 'off' });
    expect(profilePolicies(settings, 'work-acme')).toEqual({
      EMAIL: 'off',
      PHONE: 'only',
    });
  });

  it('names the types a switch would protect less', () => {
    const settings = parseSettings({ profiles: [work] });
    expect(weakerTypes(settings, 'personal', 'work-acme').sort()).toEqual([
      'EMAIL',
      'PHONE',
    ]);
    expect(weakerTypes(settings, 'work-acme', 'personal')).toEqual([]);
  });
});
