import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCardView } from '@/src/ui/cards/view.ts';
import { uiHost, type UiHost } from '@/src/ui/layer/host.ts';
import { markText } from '@/src/ui/mark/mark.ts';
import { createSummary } from '@/src/ui/mark/summary.ts';
import { createRestoredTip } from '@/src/ui/restored/tooltip.ts';

let host: UiHost;

beforeEach(() => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  host = uiHost({ shadowMode: 'open' });
});

afterEach(() => {
  host.dispose();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function root(): ShadowRoot {
  const shadow = document.querySelector('[data-promptveil-ui]')?.shadowRoot;
  if (!shadow) throw new Error('no layer');
  return shadow;
}

const RECT = new DOMRect(100, 100, 80, 16);

describe('the restored-value tooltip', () => {
  it('names PromptVeil, the type and the stand-in partly hidden; the eye shows it', () => {
    const tip = createRestoredTip(host);
    tip.show({ type: 'Email', standIn: 'kai.ross@example.net' }, RECT, true);
    const box = root().querySelector('[role="dialog"]');
    expect(box?.textContent).toContain('Restored by PromptVeil');
    expect(box?.textContent).toContain('Email');
    expect(box?.textContent).toContain('ka•••ss@example.net');
    expect(box?.textContent).not.toContain('kai.ross@example.net');
    // Focus inside for the keyboard tour; the eye shows the whole stand-in.
    const eye = root().querySelector<HTMLButtonElement>('.tip-eye');
    expect(root().activeElement).toBe(eye);
    eye?.click();
    expect(box?.textContent).toContain('kai.ross@example.net');
    expect(root().querySelector('[aria-live]')?.textContent).toContain(
      'Restored by PromptVeil. Email.',
    );
  });

  it('closes on Escape and gives the focus back', () => {
    const onClose = vi.fn();
    const tip = createRestoredTip(host, document, onClose);
    tip.show({ type: 'Name', standIn: 'Hazel Fisher' }, RECT, true);
    root()
      .querySelector('[role="dialog"]')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    expect(tip.isOpen()).toBe(false);
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('the real-values view', () => {
  it('offers a view-only dialog with the real text for a card with stand-ins', () => {
    const card = document.createElement('div');
    document.body.append(card);
    const view = createCardView({
      host,
      realText: () => 'Dear robin_hale@example.com,',
      copy: () => Promise.resolve(),
    });
    view.place([
      { key: card, rect: new DOMRect(10, 10, 300, 200), viewable: true },
    ]);
    const open = root().querySelector<HTMLButtonElement>('.card-open');
    expect(open?.getAttribute('aria-label')).toBe(
      'Show this card with real values (view only)',
    );
    open?.click();
    const dialog = root().querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Real values (view only)');
    expect(dialog?.textContent).toContain('The site still holds stand-ins');
    expect(dialog?.textContent).toContain('Dear robin_hale@example.com,');
    dialog?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(root().querySelector('.card-dialog')).toBeNull();
    view.dispose();
  });

  it('warns about a stand-in recipient, and removes buttons of cards gone', () => {
    const card = document.createElement('div');
    const view = createCardView({
      host,
      realText: () => null,
      copy: () => Promise.resolve(),
    });
    view.place([
      {
        key: card,
        rect: new DOMRect(10, 10, 300, 200),
        viewable: false,
        recipient: 'kai.ross@example.net',
      },
    ]);
    const note = root().querySelector('[role="note"]');
    expect(note?.getAttribute('aria-label')).toBe('Stand-in recipient');
    expect(note?.textContent).toContain('kai.ross@example.net, a stand-in');
    expect(root().querySelector<HTMLElement>('.card-open')?.hidden).toBe(true);
    view.place([]);
    expect(root().querySelector('[role="note"]')).toBeNull();
    view.dispose();
  });
});

describe('the last-send summary', () => {
  it('lists types and stand-ins, never a real value, with the stopped count', () => {
    const summary = createSummary(host);
    summary.open(
      {
        entries: [{ type: 'Email', standIn: 'kai.ross@example.net' }],
        blocked: 2,
        siteName: 'Claude',
      },
      RECT,
      null,
    );
    const text = root().querySelector('[role="dialog"]')?.textContent ?? '';
    expect(text).toContain('Your last message');
    expect(text).toContain('1 item was replaced by a stand-in:');
    expect(text).toContain('kai.ross@example.net');
    expect(text).toContain('2 requests stopped on this page.');
    summary.close();
    summary.open({ entries: null, blocked: 0, siteName: 'Claude' }, RECT, null);
    expect(root().textContent).toContain('Nothing sent from this tab yet.');
  });
});

describe('the mark’s blocked texts', () => {
  it('says why, in the user’s terms', () => {
    expect(markText({ kind: 'blocked', cause: 'busy' }, 'Gemini')).toBe(
      'Gemini is still answering. Nothing was sent; send again when it has finished.',
    );
    expect(markText({ kind: 'blocked', cause: 'rules' }, 'Gemini')).toContain(
      "couldn't read your rules",
    );
    expect(markText({ kind: 'blocked' }, 'Gemini')).toBe(
      "PromptVeil couldn't check this message. Nothing was sent.",
    );
  });
});
