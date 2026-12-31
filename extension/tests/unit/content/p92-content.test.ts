import { afterEach, describe, expect, it, vi } from 'vitest';
import { restoreHtml, startCopyRestore } from '@/src/content/copy-restore.ts';
import {
  applyReplacements,
  collect,
  type RestoredSpan,
} from '@/src/content/dom-text.ts';
import { blockCause } from '@/src/content/in-page-ui.ts';
import { startRenameBox } from '@/src/content/rename-box.ts';
import {
  createRestoreMatcher,
  type StandInMapping,
  type StandInSource,
} from '@/src/core/restore/index.ts';
import type { SiteAdapter } from '@/src/adapters/types.ts';

/** Fictional values. */
const MAPPING: StandInMapping = {
  standIn: 'kai.ross@example.net',
  real: 'robin_hale@example.com',
  boundary: 'email',
  entity: 'EMAIL',
};

const source: StandInSource = {
  version: 1,
  mappings: () => [MAPPING],
  subscribe: () => () => undefined,
};

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('restored spans (tooltips)', () => {
  it('records where each real value was written in its node', () => {
    const p = document.createElement('p');
    p.textContent = 'Write to kai.ross@example.net today.';
    document.body.append(p);
    const collected = collect(p);
    const matcher = createRestoreMatcher([MAPPING]);
    const spans = new WeakMap<Text, readonly RestoredSpan[]>();
    applyReplacements(
      collected,
      matcher.find(collected.text),
      new WeakMap(),
      undefined,
      spans,
    );
    const node = p.firstChild;
    if (!(node instanceof Text)) throw new Error('no text');
    expect(node.data).toBe('Write to robin_hale@example.com today.');
    expect(spans.get(node)).toEqual([
      {
        start: 9,
        end: 31,
        standIn: 'kai.ross@example.net',
        real: 'robin_hale@example.com',
        entity: 'EMAIL',
      },
    ]);
  });
});

describe('copy restoration', () => {
  it('restores stand-ins inside HTML text, keeping the markup', () => {
    const html = restoreHtml(
      '<p>Write to <b>kai.ross@example.net</b> &amp; me</p>',
      createRestoreMatcher([MAPPING]),
    );
    expect(html).toContain('robin_hale@example.com');
    expect(html).toContain('<b');
    expect(html).toContain('&amp;');
    expect(
      restoreHtml('<p>nothing here</p>', createRestoreMatcher([MAPPING])),
    ).toBeNull();
  });

  it('writes the clipboard itself only for a copy the user made', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', {
      clipboard: { writeText, write: vi.fn() },
      userActivation: { isActive: false },
    });
    const controller = new AbortController();
    const copies = startCopyRestore(source, controller.signal);
    expect(await copies.write('to kai.ross@example.net', null)).toBe(false);
    vi.stubGlobal('navigator', {
      clipboard: { writeText, write: vi.fn() },
      userActivation: { isActive: true },
    });
    expect(await copies.write('to kai.ross@example.net', null)).toBe(true);
    expect(writeText).toHaveBeenCalledWith('to robin_hale@example.com');
    // Nothing of this chat in it: the page's own write goes ahead.
    expect(await copies.write('plain text', null)).toBe(false);
    controller.abort();
  });

  it('rewrites a copy event whose handler set stand-ins', () => {
    const controller = new AbortController();
    startCopyRestore(source, controller.signal);
    const data = new Map<string, string>([
      ['text/plain', 'to kai.ross@example.net'],
    ]);
    const event = new Event('copy', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', {
      value: {
        getData: (type: string) => data.get(type) ?? '',
        setData: (type: string, value: string) => data.set(type, value),
      },
    });
    window.dispatchEvent(event);
    expect(data.get('text/plain')).toBe('to robin_hale@example.com');
    expect(event.defaultPrevented).toBe(true);
    controller.abort();
  });
});

describe('the rename box', () => {
  const restore = (text: string): string | null =>
    text.includes(MAPPING.standIn)
      ? text.replace(MAPPING.standIn, MAPPING.real)
      : null;
  const field = (attributes: Record<string, string>): HTMLInputElement => {
    const input = document.createElement('input');
    for (const [name, value] of Object.entries(attributes)) {
      input.setAttribute(name, value);
    }
    input.value = 'Notes for kai.ross@example.net';
    document.body.append(input);
    return input;
  };
  const adapterWith = (renameInputs?: string): SiteAdapter =>
    ({
      composerFor: () => null,
      ...(renameInputs === undefined ? {} : { renameInputs }),
    }) as unknown as SiteAdapter;

  it('shows the real title once in a known rename field', () => {
    const input = field({ 'data-rename': '' });
    const inputs: string[] = [];
    input.addEventListener('input', () => inputs.push(input.value));
    const controller = new AbortController();
    startRenameBox(adapterWith('[data-rename]'), restore, controller.signal);
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(input.value).toBe('Notes for robin_hale@example.com');
    expect(inputs).toEqual(['Notes for robin_hale@example.com']);
    // Typed over by the user within the same focus: left alone.
    input.value = 'Notes for kai.ross@example.net again';
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(input.value).toBe('Notes for kai.ross@example.net again');
    controller.abort();
  });

  it('never writes a real value into any other field (a search box)', () => {
    const search = field({ type: 'search' });
    const controller = new AbortController();
    startRenameBox(adapterWith('[data-rename]'), restore, controller.signal);
    search.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(search.value).toBe('Notes for kai.ross@example.net');
    controller.abort();
  });

  it('writes nothing while the adapter names no rename field', () => {
    const input = field({ 'data-rename': '' });
    const controller = new AbortController();
    startRenameBox(adapterWith(), restore, controller.signal);
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(input.value).toBe('Notes for kai.ross@example.net');
    controller.abort();
  });
});

describe('blocked causes for the mark', () => {
  it('tells a busy site and other causes apart', () => {
    expect(blockCause('send-button-stop')).toBe('busy');
    expect(blockCause('prompt-changed')).toBe('changed');
    expect(blockCause('write-mismatch')).toBe('handoff');
    expect(blockCause('send-button-missing')).toBe('handoff');
    expect(blockCause('policy-failed')).toBe('rules');
    expect(blockCause('transform-failed')).toBe('check');
  });
});
