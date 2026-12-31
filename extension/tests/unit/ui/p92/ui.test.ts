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
    expect(note?.textContent).toContain(
      'addressed to a stand-in, kai.ross@example.net.',
    );
    expect(root().querySelector<HTMLElement>('.card-open')?.hidden).toBe(true);
    view.place([]);
    expect(root().querySelector('[role="note"]')).toBeNull();
    view.dispose();
  });
});

describe('the warning on a draft the site can send elsewhere', () => {
  it('names the service, and the stand-in recipient when there is one', () => {
    const card = document.createElement('div');
    const view = createCardView({
      host,
      realText: () => 'Subject: Lunch\n\nHi Dana',
      copy: () => Promise.resolve(),
    });
    view.place([
      {
        key: card,
        rect: new DOMRect(10, 10, 300, 200),
        viewable: true,
        sendVia: 'Gmail',
      },
    ]);
    const note = root().querySelector('[role="note"]');
    expect(note?.getAttribute('aria-label')).toBe('Stand-ins in this draft');
    expect(note?.querySelector('.card-warn-text')?.textContent).toBe(
      'Stand-ins in this draft. “Send via Gmail” opens Gmail with the stand-ins, not your real values. To send it, use Show real values, then Copy with real values.',
    );
    const open = root().querySelector<HTMLElement>('.card-open');
    expect(open?.hidden).toBe(false);
    expect(open?.getAttribute('aria-label')).toBe(
      'Show this draft with real values (view only)',
    );
    view.place([
      {
        key: card,
        rect: new DOMRect(10, 10, 300, 200),
        viewable: true,
        sendVia: 'Gmail',
        recipient: 'kai.ross@example.net',
      },
    ]);
    expect(root().querySelector('[role="note"]')?.textContent).toContain(
      'opens Gmail with the stand-ins, addressed to kai.ross@example.net (a stand-in), not your real values',
    );
    view.dispose();
  });

  it('names the button after what the card is now, when its send control is drawn later', () => {
    const card = document.createElement('div');
    const view = createCardView({
      host,
      realText: () => 'Hi Dana',
      copy: () => Promise.resolve(),
    });
    const rect = new DOMRect(10, 10, 300, 200);
    view.place([{ key: card, rect, viewable: true }]);
    const open = (): HTMLElement | null =>
      root().querySelector<HTMLElement>('.card-open');
    expect(open()?.getAttribute('aria-label')).toBe(
      'Show this card with real values (view only)',
    );
    view.place([{ key: card, rect, viewable: true, sendVia: 'Gmail' }]);
    expect(root().querySelectorAll('.card-open')).toHaveLength(1);
    expect(open()?.getAttribute('aria-label')).toBe(
      'Show this draft with real values (view only)',
    );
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

describe('the note on a card the site can send', () => {
  const VIEW_HEIGHT = 800;
  beforeEach(() => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(VIEW_HEIGHT);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const make = () =>
    createCardView({
      host,
      realText: () => 'Hi Dana',
      copy: () => Promise.resolve(),
    });
  const note = () => root().querySelector<HTMLElement>('[role="note"]');
  const draft = (key: Element, rect: DOMRect, noteKey = 'draft\nGmail') => ({
    key,
    rect,
    viewable: true,
    sendVia: 'Gmail',
    noteKey,
  });

  it('sits below the card, never over it, else above it', () => {
    const view = make();
    const card = document.createElement('div');
    view.place([draft(card, new DOMRect(100, 50, 400, 300))]);
    expect(note()?.style.top).toBe('356px');
    expect(note()?.style.left).toBe('100px');
    expect(note()?.style.width).toBe('400px');
    // No room below: above the card.
    view.place([draft(card, new DOMRect(100, 400, 400, 390))]);
    expect(note()?.style.top).toBe(`${(400 - 28 - 6).toString()}px`);
    // No room either side: hidden until the page scrolls.
    view.place([draft(card, new DOMRect(100, 10, 400, 785))]);
    expect(note()?.hidden).toBe(true);
    view.dispose();
  });

  it('goes below the whole block of an email card', () => {
    const view = make();
    view.place([
      {
        key: document.createElement('div'),
        rect: new DOMRect(100, 80, 400, 200),
        viewable: true,
        recipient: 'kai.ross@example.net',
        recipientShownReal: true,
        noteRect: new DOMRect(90, 40, 420, 300),
      },
    ]);
    expect(note()?.style.top).toBe('346px');
    expect(note()?.textContent).toContain(
      'The recipient is shown with its real value; the card holds a stand-in, kai.ross@example.net.',
    );
    view.dispose();
  });

  it('closes with its button, and stays closed for that card', () => {
    const view = make();
    const card = document.createElement('div');
    const rect = new DOMRect(100, 50, 400, 300);
    view.place([draft(card, rect)]);
    const shut = note()?.querySelector<HTMLButtonElement>('button');
    expect(shut?.getAttribute('aria-label')).toBe('Close this note');
    shut?.click();
    expect(note()).toBeNull();
    // The open button takes the focus back.
    expect(root().activeElement?.className).toBe('card-open');
    view.place([draft(card, rect)]);
    expect(note()).toBeNull();
    // The site draws the same draft again: still closed.
    view.place([draft(document.createElement('div'), rect)]);
    expect(note()).toBeNull();
    // Another draft: its own note.
    view.place([draft(document.createElement('div'), rect, 'draft\nother')]);
    expect(note()).not.toBeNull();
    view.dispose();
  });
});
