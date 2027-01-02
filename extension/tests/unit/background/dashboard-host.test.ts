import { describe, expect, it, vi } from 'vitest';
import {
  isDashboardPage,
  RATE_LIMIT,
  registerDashboardHandler,
  type ExternalListener,
} from '@/src/background/dashboard-host.ts';
import {
  settingsOverview,
  siteStatuses,
  summariseLog,
  summaryStart,
} from '@/src/core/dashboard/summary.ts';
import type { LogEntry } from '@/src/core/vault/log.ts';
import {
  parseDashboardRequest,
  type DashboardResponse,
} from '@/src/shared/dashboard-protocol.ts';
import { parseSettings } from '@/src/shared/settings-store.ts';
import type { Settings } from '@/src/shared/settings.ts';

const PAGE = 'https://elimukiazolu.github.io/PromptVeil/dashboard.html';
const NOW = new Date(2027, 0, 2, 15, 0, 0).getTime();
const DAY = 24 * 60 * 60 * 1000;
const dashboard = {
  url: `${PAGE}?id=x`,
  origin: 'https://elimukiazolu.github.io',
  tab: { id: 7 },
  frameId: 0,
};

const settings = (change: Partial<Settings> = {}): Settings => ({
  ...parseSettings({}),
  ...change,
});

const row = (change: Partial<LogEntry>): LogEntry => ({
  timestamp: NOW - 1000,
  site: 'chatgpt',
  conversationId: 'chatgpt:abc',
  action: 'masked',
  counts: { EMAIL: 1 },
  standIns: ['stand.in@example.net'],
  riskLevel: 'low',
  riskClues: ['AGE'],
  profile: 'Consulting for Acme',
  ...change,
});

describe('parseDashboardRequest', () => {
  it('accepts exactly {v: 1, type} with a known type', () => {
    for (const type of ['status', 'log-summary', 'settings', 'open-options']) {
      expect(parseDashboardRequest({ v: 1, type })).toEqual({ v: 1, type });
    }
  });

  it('refuses anything else', () => {
    for (const value of [
      null,
      'status',
      [],
      { type: 'status' },
      { v: 2, type: 'status' },
      { v: 1, type: 'settings.change' },
      { v: 1, type: 'status', extra: true },
      { v: '1', type: 'status' },
      Object.assign(Object.create({ v: 1, type: 'status' }) as object, {}),
    ]) {
      expect(parseDashboardRequest(value)).toBeNull();
    }
  });
});

describe('isDashboardPage', () => {
  it('accepts the dashboard page top frame', () => {
    expect(isDashboardPage(dashboard)).toBe(true);
  });

  it('refuses other pages, frames, origins and extensions', () => {
    expect(
      isDashboardPage({
        ...dashboard,
        url: 'https://elimukiazolu.github.io/PromptVeil/',
      }),
    ).toBe(false);
    expect(
      isDashboardPage({
        ...dashboard,
        url: 'https://elimukiazolu.github.io/Other/dashboard.html',
      }),
    ).toBe(false);
    expect(
      isDashboardPage({
        ...dashboard,
        url: 'https://evil.example/PromptVeil/dashboard.html',
        origin: 'https://evil.example',
      }),
    ).toBe(false);
    expect(
      isDashboardPage({ ...dashboard, origin: 'https://evil.example' }),
    ).toBe(false);
    expect(isDashboardPage({ ...dashboard, frameId: 3 })).toBe(false);
    expect(isDashboardPage({ url: PAGE, frameId: 0 })).toBe(false);
    expect(
      isDashboardPage({ ...dashboard, id: 'abcdefghijklmnopabcdefghijklmnop' }),
    ).toBe(false);
    expect(isDashboardPage({ ...dashboard, url: 'not a url' })).toBe(false);
  });
});

describe('summariseLog', () => {
  it('counts by day, type, site and risk, and nothing else', () => {
    const summary = summariseLog(
      [
        row({}),
        row({
          counts: { PERSON: 2, PHONE: 1 },
          site: 'claude',
          riskLevel: 'high',
        }),
        row({ action: 'restored', counts: { EMAIL: 3 } }),
        row({ action: 'blocked', counts: { EMAIL: 1 } }),
        row({ action: 'released', counts: { PHONE: 1 } }),
        row({ action: 'cancelled', counts: {} }),
        row({ action: 'uploaded', counts: { EMAIL: 2 } }),
        row({ timestamp: NOW - 2 * DAY, counts: { EMAIL: 4 } }),
        row({ timestamp: NOW - 40 * DAY, counts: { EMAIL: 9 } }),
      ],
      NOW,
    );
    expect(summary.days).toHaveLength(30);
    expect(summary.days.at(-1)).toEqual({
      day: '2027-01-02',
      masked: 4,
      restored: 3,
      blocked: 1,
      released: 1,
      cancelled: 1,
      uploaded: 1,
    });
    expect(summary.days.at(-3)?.masked).toBe(4);
    expect(summary.maskedByType).toEqual({ EMAIL: 5, PERSON: 2, PHONE: 1 });
    expect(summary.maskedBySite).toEqual({ chatgpt: 5, claude: 3 });
    expect(summary.risk).toEqual({ low: 2, medium: 0, high: 1 });
    const text = JSON.stringify(summary);
    expect(text).not.toContain('stand.in');
    expect(text).not.toContain('abc');
    expect(text).not.toContain('Acme');
    expect(text).not.toContain('AGE');
  });

  it('starts at midnight 29 days before today', () => {
    expect(summaryStart(NOW)).toBe(new Date(2026, 11, 4).getTime());
  });
});

describe('settingsOverview', () => {
  it('shares setting values and policies, not names', () => {
    const overview = settingsOverview(
      settings({
        typePolicies: {
          EMAIL: 'off',
          PHONE: 'all',
          'NATIONAL_ID:IN_AADHAAR': 'only',
        },
        profiles: [
          { id: 'acme', name: 'Consulting for Acme', typePolicies: {} },
        ],
        siteProfiles: { claude: 'acme', chatgpt: 'gone' },
      }),
    );
    expect(overview.policies).toEqual([
      { target: 'EMAIL', mode: 'off' },
      { target: 'NATIONAL_ID:IN_AADHAAR', mode: 'only' },
    ]);
    expect(overview.workProfiles).toBe(1);
    expect(overview.sitesOnWorkProfile).toEqual(['claude']);
    expect(JSON.stringify(overview)).not.toContain('Acme');
  });
});

describe('siteStatuses', () => {
  const sites = [
    { id: 'chatgpt', name: 'ChatGPT' },
    { id: 'claude', name: 'Claude' },
  ] as const;

  it('shows on, off and paused sites', () => {
    const statuses = siteStatuses(
      settings({
        sites: {
          chatgpt: { enabled: true },
          claude: { enabled: false },
          gemini: { enabled: true },
        },
        sitePausedUntil: { chatgpt: NOW + 60_000 },
      }),
      sites,
      NOW,
    );
    expect(statuses).toEqual([
      {
        id: 'chatgpt',
        name: 'ChatGPT',
        enabled: true,
        paused: true,
        pauseEnds: NOW + 60_000,
      },
      {
        id: 'claude',
        name: 'Claude',
        enabled: false,
        paused: true,
        pauseEnds: null,
      },
    ]);
  });

  it('is not paused after a pause ended', () => {
    const [status] = siteStatuses(
      settings({ pausedUntil: NOW - 1 }),
      sites,
      NOW,
    );
    expect(status?.paused).toBe(false);
  });
});

describe('registerDashboardHandler', () => {
  function setUp(overrides: { listLogs?: () => Promise<LogEntry[]> } = {}) {
    let listener: ExternalListener | null = null;
    const openOptions = vi.fn(() => Promise.resolve());
    const readSettings = vi.fn(() => Promise.resolve(settings()));
    const listLogs = vi.fn(
      overrides.listLogs ?? (() => Promise.resolve([row({})])),
    );
    const failed = vi.fn();
    let now = NOW;
    const remove = registerDashboardHandler({
      onMessageExternal: {
        addListener: (l) => {
          listener = l;
        },
        removeListener: () => {
          listener = null;
        },
      },
      version: '1.0.2',
      sites: () => [{ id: 'chatgpt', name: 'ChatGPT' }],
      readSettings,
      listLogs,
      openOptions,
      now: () => now,
      failed,
    });
    const ask = (
      message: unknown,
      sender: Parameters<ExternalListener>[1] = dashboard,
    ) =>
      new Promise<DashboardResponse>((resolve) => {
        if (listener === null) throw new Error('no listener');
        listener(message, sender, resolve);
      });
    return {
      ask,
      openOptions,
      readSettings,
      listLogs,
      failed,
      remove,
      tick: (ms: number) => (now += ms),
    };
  }

  it('answers the dashboard page', async () => {
    const { ask, openOptions, listLogs } = setUp();
    const status = await ask({ v: 1, type: 'status' });
    expect(status).toMatchObject({
      ok: true,
      type: 'status',
      data: {
        version: '1.0.2',
        enabled: true,
        sites: [{ id: 'chatgpt', paused: false }],
      },
    });
    const log = await ask({ v: 1, type: 'log-summary' });
    expect(log).toMatchObject({ ok: true, type: 'log-summary' });
    expect(listLogs).toHaveBeenCalledWith({ from: summaryStart(NOW), to: NOW });
    expect(JSON.stringify(log)).not.toContain('stand.in');
    expect(await ask({ v: 1, type: 'settings' })).toMatchObject({
      ok: true,
      type: 'settings',
    });
    expect(await ask({ v: 1, type: 'open-options' })).toEqual({
      v: 1,
      ok: true,
      type: 'open-options',
      data: null,
    });
    expect(openOptions).toHaveBeenCalledTimes(1);
  });

  it('refuses other senders before reading anything', async () => {
    const { ask, readSettings, listLogs } = setUp();
    expect(
      await ask(
        { v: 1, type: 'status' },
        { ...dashboard, url: 'https://other.test/' },
      ),
    ).toEqual({ v: 1, ok: false, error: 'forbidden' });
    expect(readSettings).not.toHaveBeenCalled();
    expect(listLogs).not.toHaveBeenCalled();
  });

  it('refuses requests outside the schema', async () => {
    const { ask, openOptions } = setUp();
    expect(await ask({ v: 1, type: 'settings.set', enabled: false })).toEqual({
      v: 1,
      ok: false,
      error: 'bad-request',
    });
    expect(openOptions).not.toHaveBeenCalled();
  });

  it('limits how often a tab may ask', async () => {
    const { ask, tick } = setUp();
    for (let i = 0; i < RATE_LIMIT; i += 1) {
      expect((await ask({ v: 1, type: 'status' })).ok).toBe(true);
    }
    expect(await ask({ v: 1, type: 'status' })).toEqual({
      v: 1,
      ok: false,
      error: 'busy',
    });
    tick(10_001);
    expect((await ask({ v: 1, type: 'status' })).ok).toBe(true);
  });

  it('answers unavailable when the log cannot be read', async () => {
    const { ask, failed } = setUp({
      listLogs: () => Promise.reject(new Error('locked')),
    });
    expect(await ask({ v: 1, type: 'log-summary' })).toEqual({
      v: 1,
      ok: false,
      error: 'unavailable',
    });
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it('stops listening when removed', async () => {
    const { remove, ask } = setUp();
    remove();
    await expect(ask({ v: 1, type: 'status' })).rejects.toThrow('no listener');
  });
});
