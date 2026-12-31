/**
 * The real-values view on claude.ai's email drafts (release-gating finding
 * 3): the draft's fields hold stand-ins, so the view offers the draft with
 * real values and warns that "Send via Gmail" hands Gmail the stand-ins.
 * Fictional values only.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClaudeAdapter } from '@/src/adapters/claude.ts';
import { startRealValuesView } from '@/src/content/real-values.ts';
import type { StandInMapping } from '@/src/core/restore/index.ts';
import { uiHost, type UiHost } from '@/src/ui/layer/host.ts';

const MAPPINGS: StandInMapping[] = [
  { standIn: 'Robin', real: 'Dana', boundary: 'name', netForms: [] },
  {
    standIn: 'robin.e@example.org',
    real: 'dana.whitfield@example.com',
    boundary: 'word',
    netForms: [],
  },
  {
    standIn: 'Harlow Freight',
    real: 'Corvane Logistics',
    boundary: 'word',
    netForms: [],
  },
];

let host: UiHost;
let stop: AbortController;

function load(): void {
  const html = readFileSync(
    resolve('tests/fixtures/sites/claude/email-draft.html'),
    'utf8',
  );
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  document.body.replaceChildren(
    ...Array.from(parsed.body.childNodes, (node) =>
      document.importNode(node, true),
    ),
  );
}

function shadow(): ShadowRoot {
  const root = document.querySelector('[data-promptveil-ui]')?.shadowRoot;
  if (!root) throw new Error('no layer');
  return root;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  // jsdom lays nothing out: give every element a visible box.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(20, 40, 600, 300),
  );
  host = uiHost({ shadowMode: 'open' });
  stop = new AbortController();
});

afterEach(() => {
  stop.abort();
  host.dispose();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the real-values view on a claude.ai email draft', () => {
  it('opens the draft with real values and warns about Send via Gmail', () => {
    load();
    startRealValuesView({
      adapter: createClaudeAdapter(),
      host,
      source: {
        version: 1,
        mappings: () => MAPPINGS,
        subscribe: () => () => undefined,
      },
      signal: stop.signal,
    });
    const open = shadow().querySelector<HTMLButtonElement>('.card-open');
    expect(open?.hidden).toBe(false);
    const note = shadow().querySelector('[role="note"]');
    expect(note?.textContent).toContain(
      '“Send via Gmail” opens Gmail with the stand-ins',
    );
    expect(note?.textContent).toContain('robin.e@example.org (a stand-in)');
    open?.click();
    const dialog = shadow().querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Subject: Lunch on Friday');
    expect(dialog?.textContent).toContain(
      'Hi Dana,\n\nWould you like to join me for lunch on Friday at Corvane Logistics? Reply to dana.whitfield@example.com.',
    );
    // Nothing in the draft itself changed.
    expect(
      document.querySelector<HTMLTextAreaElement>(
        'textarea[data-copy-as-text="true"]',
      )?.value,
    ).toContain('Hi Robin,');
  });

  it('offers nothing for a draft without this chat’s stand-ins', () => {
    load();
    startRealValuesView({
      adapter: createClaudeAdapter(),
      host,
      source: {
        version: 1,
        mappings: () => [],
        subscribe: () => () => undefined,
      },
      signal: stop.signal,
    });
    expect(shadow().querySelector('.card-open')).toBeNull();
    expect(shadow().querySelector('[role="note"]')).toBeNull();
  });

  it('offers the view for a draft naming someone by first name only', () => {
    load();
    const field = document.querySelector<HTMLTextAreaElement>(
      'textarea[data-copy-as-text="true"]',
    );
    if (!field) throw new Error('fixture changed');
    // Release finding (owner, 31 Dec): "Hi Amanda … Friday", no address.
    field.value = 'Hi Robin,\n\nSee you on Friday.\n\nBest, Sam';
    const first: StandInMapping[] = [
      { standIn: 'Robin', real: 'Dana', boundary: 'name', netForms: [] },
    ];
    startRealValuesView({
      adapter: createClaudeAdapter(),
      host,
      source: {
        version: 1,
        mappings: () => first,
        subscribe: () => () => undefined,
      },
      signal: stop.signal,
    });
    const open = shadow().querySelector<HTMLButtonElement>('.card-open');
    expect(open?.hidden).toBe(false);
    expect(shadow().querySelector('[role="note"]')?.textContent).toContain(
      'Send via Gmail',
    );
    open?.click();
    expect(shadow().querySelector('[role="dialog"]')?.textContent).toContain(
      'Hi Dana,\n\nSee you on Friday.',
    );
  });

  it('finds drafts drawn after it started, in a new chat', () => {
    startRealValuesView({
      adapter: createClaudeAdapter(),
      host,
      source: {
        version: 1,
        mappings: () => MAPPINGS,
        subscribe: () => () => undefined,
      },
      signal: stop.signal,
    });
    expect(shadow().querySelector('.card-open')).toBeNull();
    // The site moves to another chat in the page and draws its reply.
    load();
    vi.advanceTimersByTime(1_000);
    expect(
      shadow().querySelector<HTMLButtonElement>('.card-open')?.hidden,
    ).toBe(false);
    // Leaving it removes the button; the next chat's draft gets its own.
    document.body.replaceChildren();
    vi.advanceTimersByTime(1_000);
    expect(shadow().querySelector('.card-open')).toBeNull();
    load();
    vi.advanceTimersByTime(1_000);
    expect(shadow().querySelectorAll('.card-open')).toHaveLength(1);
  });
});
