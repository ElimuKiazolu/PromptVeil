import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewRequest } from '@/src/core/review/types.ts';
import { uiHost, type UiHost } from '@/src/ui/layer/host.ts';
import { createStatusMark, markText } from '@/src/ui/mark/mark.ts';
import { openReviewPanel } from '@/src/ui/review/panel.ts';
import { contrast, COLOR_TOKENS } from '@/src/ui/tokens.ts';

/** Fictional values. */
const REQUEST: ReviewRequest = {
  text: 'Mail robin_hale@example.com today.',
  items: [
    {
      key: 'e',
      item: {
        type: 'EMAIL',
        subtype: null,
        country: null,
        value: 'robin_hale@example.com',
        normalised: 'robin_hale@example.com',
      },
      status: 'confirmed',
      reason: 'rule',
      standIn: 'kai.ross@example.net',
      existing: false,
      count: 1,
    },
  ],
  spans: [{ start: 5, end: 27, key: 'e' }],
  requested: true,
};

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

function open(save = vi.fn(() => Promise.resolve())) {
  const answer = openReviewPanel(REQUEST, {
    host,
    anchor: () => null,
    site: 'claude',
    siteName: 'Claude',
    typeLabel: () => 'Email',
    check: (_item, standIn) =>
      standIn.endsWith('@gmail.com')
        ? { errors: ['email-deliverable'], warnings: [] }
        : { errors: [], warnings: [] },
    save,
  });
  return { answer, save };
}

const button = (name: string): HTMLButtonElement => {
  const found = [...root().querySelectorAll('button')].find(
    (b) => b.textContent === name,
  );
  if (found === undefined) throw new Error(`no button ${name}`);
  return found;
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the Review panel', () => {
  it('is a labelled modal dialog listing the value partly hidden, with its stand-in', () => {
    void open();
    const dialog = root().querySelector('[role="dialog"]');
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    const title = root().getElementById(
      dialog?.getAttribute('aria-labelledby') ?? '',
    );
    expect(title?.textContent).toBe('PromptVeil found 1 item');
    const text = dialog?.textContent ?? '';
    expect(text).toContain('ro•••le@example.com');
    expect(text).not.toContain('robin_hale@example.com');
    expect(text).toContain('kai.ross@example.net');
    expect(text).toContain('Found by a format rule');
    // The first choice has the focus.
    expect(root().activeElement?.tagName).toBe('SELECT');
  });

  it('shows the real value only with the eye button', () => {
    void open();
    const eye = root().querySelector<HTMLButtonElement>('.eye');
    eye?.click();
    expect(root().textContent).toContain('robin_hale@example.com');
    expect(root().querySelector('.eye')?.getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('resolves with the choices on Send protected and closes', async () => {
    const { answer, save } = open();
    button('Send protected').click();
    const result = await answer;
    expect(result?.choices.get('e')).toEqual({ action: 'mask' });
    expect(save).not.toHaveBeenCalled();
    // The panel is gone (and the layer with its last part).
    expect(
      document
        .querySelector('[data-promptveil-ui]')
        ?.shadowRoot?.querySelector('[role="dialog"]') ?? null,
    ).toBeNull();
  });

  it('resolves null on Cancel and on Escape', async () => {
    const first = open();
    button('Cancel').click();
    expect(await first.answer).toBeNull();
    const second = open();
    root()
      .querySelector('[role="dialog"]')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    expect(await second.answer).toBeNull();
  });

  it('sends with Ctrl+Enter', async () => {
    const { answer } = open();
    root()
      .querySelector('[role="dialog"]')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          ctrlKey: true,
          bubbles: true,
        }),
      );
    expect((await answer)?.choices.get('e')).toEqual({ action: 'mask' });
  });

  it('refuses an unsafe own stand-in, then saves a safe one as a rule before sending', async () => {
    const { answer, save } = open();
    const select = root().querySelector('select');
    if (select === null) throw new Error('no select');
    select.value = 'own';
    select.dispatchEvent(new Event('change'));
    const input = root().querySelector('input');
    if (input === null) throw new Error('no input');
    input.value = 'x@gmail.com';
    input.dispatchEvent(new Event('input'));
    expect(root().textContent).toContain('Can’t use this');
    expect(button('Send protected').getAttribute('aria-disabled')).toBe('true');
    button('Send protected').click();
    await settle();
    expect(save).not.toHaveBeenCalled();
    input.value = 'dana@example.org';
    input.dispatchEvent(new Event('input'));
    expect(button('Send protected').getAttribute('aria-disabled')).toBe(
      'false',
    );
    button('Send protected').click();
    const result = await answer;
    expect(result?.choices.get('e')).toEqual({
      action: 'mask',
      standIn: 'dana@example.org',
    });
    expect(save).toHaveBeenCalledWith([
      expect.objectContaining({
        list: 'always_mask',
        standIn: 'dana@example.org',
        scope: 'everywhere',
      }),
    ]);
  });

  it('stays open and sends nothing when the choices cannot be saved', async () => {
    const { answer } = open(vi.fn(() => Promise.reject(new Error('vault'))));
    const select = root().querySelector('select');
    if (select === null) throw new Error('no select');
    select.value = 'never';
    select.dispatchEvent(new Event('change'));
    button('Send protected').click();
    await settle();
    await settle();
    expect(root().textContent).toContain('nothing was sent');
    button('Cancel').click();
    expect(await answer).toBeNull();
  });

  it('shows the prompt as the AI receives it', () => {
    void open();
    button('Show what the AI will receive').click();
    expect(root().querySelector('.preview')?.textContent).toBe(
      'Mail kai.ross@example.net today.',
    );
  });
});

describe('the status mark', () => {
  it('names its state in text and changes it', () => {
    const mark = createStatusMark({
      host,
      anchor: () => null,
      onActivate: () => undefined,
      siteName: 'Gemini',
    });
    const markButton = root().querySelector('.mark');
    expect(markButton?.getAttribute('aria-label')).toBe(
      'PromptVeil: PromptVeil is on for this chat',
    );
    mark.set({ kind: 'masked', count: 3 });
    expect(markButton?.getAttribute('aria-label')).toBe(
      'PromptVeil: PromptVeil protected 3 items in your last message',
    );
    expect(root().querySelector('[aria-live]')?.textContent).toBe(
      'PromptVeil protected 3 items in your last message',
    );
    mark.set({ kind: 'paused' });
    expect(markButton?.getAttribute('data-state')).toBe('paused');
    expect(markText({ kind: 'paused' }, 'Gemini')).toContain(
      'paused on Gemini',
    );
    // A live region without a role (a status role would read as a notice).
    expect(root().querySelector('[role="status"]')).toBeNull();
    mark.dispose();
  });

  it('opens on click', () => {
    const onActivate = vi.fn();
    createStatusMark({
      host,
      anchor: () => null,
      onActivate,
      siteName: 'Claude',
    });
    root().querySelector<HTMLButtonElement>('.mark')?.click();
    expect(onActivate).toHaveBeenCalledTimes(1);
  });
});

describe('layer colours', () => {
  it('meets AA for text in both themes', () => {
    const muted = { light: '#4d5551', dark: '#b9c4bd' };
    expect(contrast(muted.light, COLOR_TOKENS.mist)).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(contrast(muted.dark, COLOR_TOKENS.night)).toBeGreaterThanOrEqual(
      4.5,
    );
    // Stand-in chips: copper ink on copper tint; the dark pair from 04 §5.1.
    expect(
      contrast(COLOR_TOKENS['copper-ink'], COLOR_TOKENS['copper-tint']),
    ).toBeGreaterThanOrEqual(4.5);
    expect(contrast('#f0c6aa', '#3a2418')).toBeGreaterThanOrEqual(4.5);
    // The count bubble and the primary button.
    expect(
      contrast(COLOR_TOKENS.mist, COLOR_TOKENS['copper-ink']),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(COLOR_TOKENS.mist, COLOR_TOKENS.spruce),
    ).toBeGreaterThanOrEqual(4.5);
    // The mark's shapes against its own background (non-text, 3:1).
    expect(
      contrast(COLOR_TOKENS.spruce, COLOR_TOKENS.mist),
    ).toBeGreaterThanOrEqual(3);
    expect(
      contrast(COLOR_TOKENS.mist, COLOR_TOKENS.night),
    ).toBeGreaterThanOrEqual(3);
    expect(
      contrast(COLOR_TOKENS['copper-light'], COLOR_TOKENS.night),
    ).toBeGreaterThanOrEqual(3);
    expect(
      contrast(COLOR_TOKENS.copper, COLOR_TOKENS.mist),
    ).toBeGreaterThanOrEqual(3);
  });
});
