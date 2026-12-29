import { NER_MODEL, NER_MODELS } from '@/src/shared/ner-model.ts';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PIPELINE_SETTINGS,
  effectiveHomeRegions,
  isPausedFor,
  parsePipelineSettings,
  watchSettings,
  type SettingsChangesLike,
} from '@/src/content/settings.ts';
import { MASKABLE_TYPES } from '@/src/core/pipeline.ts';

type Listener = Parameters<SettingsChangesLike['addListener']>[0];

function changes() {
  const listeners = new Set<Listener>();
  return {
    api: {
      addListener: (listener: Listener) => listeners.add(listener),
      removeListener: (listener: Listener) => listeners.delete(listener),
    } satisfies SettingsChangesLike,
    fire(changed: Record<string, { newValue?: unknown }>, area = 'local') {
      for (const listener of listeners) listener(changed, area);
    },
    count: () => listeners.size,
  };
}

describe('parsePipelineSettings', () => {
  it('defaults to every maskable type and every pack', () => {
    expect([...DEFAULT_PIPELINE_SETTINGS.entityTypes].sort()).toEqual(
      [...MASKABLE_TYPES].sort(),
    );
    expect(DEFAULT_PIPELINE_SETTINGS.idPacks.GB).toBe(true);
    expect(DEFAULT_PIPELINE_SETTINGS.homeRegions).toEqual([]);
  });

  it('switches off only types set to false, and only maskable ones count', () => {
    const settings = parsePipelineSettings({
      entityTypes: { CARD: false, PHONE: true, DATE: true, SECRET: 'no' },
    });
    expect(settings.entityTypes.has('CARD')).toBe(false);
    expect(settings.entityTypes.has('PHONE')).toBe(true);
    expect(settings.entityTypes.has('SECRET')).toBe(true);
    // No stand-in generator: never masked, whatever the switch says.
    expect(settings.entityTypes.has('DATE')).toBe(false);
    // Names, organisations and addresses are masked live since P7.2.
    expect(settings.entityTypes.has('PERSON')).toBe(true);
    expect(settings.entityTypes.has('ORG')).toBe(true);
    expect(settings.entityTypes.has('ADDRESS')).toBe(true);
  });

  it('reads the NER threshold (0–1) and the public-name switch', () => {
    const model = NER_MODEL.threshold;
    expect(DEFAULT_PIPELINE_SETTINGS.nerThreshold).toBe(model);
    expect(DEFAULT_PIPELINE_SETTINGS.keepPublicNames).toBe(true);
    expect(parsePipelineSettings({ nerThreshold: 0.83 }).nerThreshold).toBe(
      0.83,
    );
    expect(parsePipelineSettings({ nerThreshold: 1.5 }).nerThreshold).toBe(
      model,
    );
    expect(parsePipelineSettings({ nerThreshold: '0.7' }).nerThreshold).toBe(
      model,
    );
    expect(
      parsePipelineSettings({ keepPublicNames: false }).keepPublicNames,
    ).toBe(false);
  });

  it('gives a stored model default the shipped model threshold', () => {
    // A backup import stores every field: a value that is some model's
    // calibrated default (or the pre-P7.3 0.6) was never the user's choice.
    for (const stored of [
      0.6,
      ...Object.values(NER_MODELS).map((m) => m.threshold),
    ]) {
      expect(parsePipelineSettings({ nerThreshold: stored }).nerThreshold).toBe(
        NER_MODEL.threshold,
      );
    }
    expect(parsePipelineSettings({ keepPublicNames: 0 }).keepPublicNames).toBe(
      true,
    );
  });

  it('falls back field by field on malformed values', () => {
    const settings = parsePipelineSettings({
      entityTypes: 'all',
      idPacks: { BR: false, XX: false, GB: 'yes' },
      homeRegions: ['GB', 'nope', 7, 'BR'],
    });
    expect(settings.entityTypes).toEqual(DEFAULT_PIPELINE_SETTINGS.entityTypes);
    expect(settings.idPacks).toEqual({ BR: false });
    expect(settings.homeRegions).toEqual(['GB', 'BR']);
  });

  it('keeps the city in address stand-ins unless switched off', () => {
    expect(DEFAULT_PIPELINE_SETTINGS.keepCity).toBe(true);
    expect(parsePipelineSettings({ keepCity: false }).keepCity).toBe(false);
    expect(parsePipelineSettings({ keepCity: 'no' }).keepCity).toBe(true);
  });

  it('leaves private IP addresses alone unless switched on', () => {
    expect(DEFAULT_PIPELINE_SETTINGS.maskPrivateIps).toBe(false);
    expect(parsePipelineSettings({ maskPrivateIps: true }).maskPrivateIps).toBe(
      true,
    );
    expect(parsePipelineSettings({ maskPrivateIps: 1 }).maskPrivateIps).toBe(
      false,
    );
  });

  it('takes home regions from the browser languages until they are set', () => {
    expect(effectiveHomeRegions(DEFAULT_PIPELINE_SETTINGS, ['FR'])).toEqual([
      'FR',
    ]);
    expect(
      effectiveHomeRegions(parsePipelineSettings({ homeRegions: ['IN'] }), [
        'FR',
      ]),
    ).toEqual(['IN']);
  });
});

describe('watchSettings', () => {
  it('reads the stored settings and follows later changes', async () => {
    const events = changes();
    const watcher = watchSettings(
      { get: () => Promise.resolve({ entityTypes: { CARD: false } }) },
      events.api,
    );
    expect((await watcher.ready()).entityTypes.has('CARD')).toBe(false);
    const seen: boolean[] = [];
    watcher.subscribe((settings) => {
      seen.push(settings.entityTypes.has('CARD'));
    });
    events.fire({ entityTypes: { newValue: { CARD: true } } });
    events.fire({ retentionDays: { newValue: 7 } });
    events.fire({ entityTypes: { newValue: { CARD: false } } }, 'sync');
    events.fire({ entityTypes: {} });
    // Every setting is followed (P10: the content script reads them all).
    expect(seen).toEqual([true, true, true]);
    watcher.dispose();
    expect(events.count()).toBe(0);
  });

  it('applies a change made while the first read runs', async () => {
    const events = changes();
    let resolve: (values: Record<string, unknown>) => void = () => undefined;
    const watcher = watchSettings(
      {
        get: () =>
          new Promise((done) => {
            resolve = done;
          }),
      },
      events.api,
    );
    events.fire({ idPacks: { newValue: { DE: false } } });
    resolve({ idPacks: { DE: true } });
    expect((await watcher.ready()).idPacks).toEqual({ DE: false });
  });

  it('uses the defaults when the read fails', async () => {
    const watcher = watchSettings(
      { get: () => Promise.reject(new Error('storage unavailable')) },
      changes().api,
    );
    expect(await watcher.ready()).toBe(DEFAULT_PIPELINE_SETTINGS);
  });
});

describe('the pause (P9)', () => {
  it('pauses a site switched off, everything when disabled, until a time', () => {
    const base = parsePipelineSettings({});
    expect(isPausedFor(base, 'claude', 1_000)).toBe(false);
    expect(
      isPausedFor(
        parsePipelineSettings({ sites: { claude: { enabled: false } } }),
        'claude',
        1_000,
      ),
    ).toBe(true);
    expect(
      isPausedFor(
        parsePipelineSettings({ sites: { claude: { enabled: false } } }),
        'chatgpt',
        1_000,
      ),
    ).toBe(false);
    expect(
      isPausedFor(parsePipelineSettings({ enabled: false }), 'gemini', 1_000),
    ).toBe(true);
    const until = parsePipelineSettings({ pausedUntil: 5_000 });
    expect(isPausedFor(until, 'gemini', 1_000)).toBe(true);
    expect(isPausedFor(until, 'gemini', 6_000)).toBe(false);
    // Malformed values keep PromptVeil on.
    expect(
      isPausedFor(
        parsePipelineSettings({ enabled: 'no', sites: 'x', pausedUntil: 'y' }),
        'chatgpt',
        1_000,
      ),
    ).toBe(false);
  });
});
