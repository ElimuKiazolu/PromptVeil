/**
 * The Connect email warning on ChatGPT's email cards (release finding,
 * owner, 31 Dec 2026): the recipient line sits outside the card's editor
 * and shows the real address (restored for display) while the card holds
 * the stand-in. The warning must show whenever the recipient is a
 * stand-in. Fictional values only.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChatGptAdapter } from '@/src/adapters/chatgpt.ts';
import type { RestoredSpan } from '@/src/content/dom-text.ts';
import { startRealValuesView } from '@/src/content/real-values.ts';
import type { RestoredText } from '@/src/content/restorer.ts';
import type { StandInMapping } from '@/src/core/restore/index.ts';
import { uiHost, type UiHost } from '@/src/ui/layer/host.ts';

const STAND_IN = 'kai.ross@example.net';
const REAL = 'robin_hale@example.com';
const MAPPINGS: StandInMapping[] = [
  { standIn: STAND_IN, real: REAL, boundary: 'email', entity: 'EMAIL' },
];

let host: UiHost;
let stop: AbortController;

/** The card, with a body naming no one and the "To" line above the editor. */
function load(): Text {
  const html = readFileSync(
    resolve('tests/fixtures/sites/chatgpt/reply-writing-block.html'),
    'utf8',
  );
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  document.body.replaceChildren(
    ...Array.from(parsed.body.childNodes, (node) =>
      document.importNode(node, true),
    ),
  );
  const editor = document.querySelector('.ProseMirror');
  const header = document.querySelector('header');
  if (!editor || !header) throw new Error('fixture changed');
  const paragraph = document.createElement('p');
  paragraph.textContent = 'See you on Friday.';
  editor.replaceChildren(paragraph);
  // The restorer showed the recipient real: the line reads the real address.
  const to = document.createElement('div');
  const shown = document.createTextNode(`To: ${REAL}`);
  to.append(shown);
  header.after(to);
  const connect = document.createElement('button');
  connect.type = 'button';
  connect.textContent = 'Connect email';
  header.parentElement?.append(connect);
  return shown;
}

/** The restorer's record: the real address it wrote in the "To" line. */
function restoredIn(node: Text): RestoredText {
  const span: RestoredSpan = {
    start: 4,
    end: 4 + REAL.length,
    standIn: STAND_IN,
    real: REAL,
    entity: 'EMAIL',
  };
  return {
    spanAt: () => null,
    spansIn: (root) => (root.contains(node) ? [{ node, span }] : []),
    onChange: () => () => undefined,
  };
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

describe('the Connect email warning on a ChatGPT email card', () => {
  it('finds the card block around the editor', () => {
    load();
    const editor = document.querySelector('.writing-block-editor');
    if (!editor) throw new Error('fixture changed');
    const block = createChatGptAdapter().emailCardBlock?.(editor);
    expect(block?.querySelector('header')).not.toBeNull();
    expect(block?.textContent).toContain('Connect email');
  });

  it('warns when only the recipient line, shown real, holds the stand-in', () => {
    const shown = load();
    startRealValuesView({
      adapter: createChatGptAdapter(),
      host,
      source: {
        version: 1,
        mappings: () => MAPPINGS,
        subscribe: () => () => undefined,
      },
      restored: restoredIn(shown),
      signal: stop.signal,
    });
    const note = shadow().querySelector('[role="note"]');
    expect(note?.getAttribute('aria-label')).toBe('Stand-in recipient');
    expect(note?.textContent).toContain(
      `The recipient is shown with its real value; the card holds a stand-in, ${STAND_IN}.`,
    );
    expect(note?.textContent).toContain('Connect email');
    expect(note?.textContent).not.toContain(REAL);
  });
});
