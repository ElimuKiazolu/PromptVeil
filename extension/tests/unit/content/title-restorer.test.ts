import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHATGPT_TITLES } from '@/src/adapters/chatgpt.ts';
import { CLAUDE_TITLES } from '@/src/adapters/claude.ts';
import { collect } from '@/src/content/dom-text.ts';
import { startTitleRestorer } from '@/src/content/title-restorer.ts';
import type {
  StandInMapping,
  StandInSource,
} from '@/src/core/restore/types.ts';

// Fictional names; stand-ins as a site would show them in titles.
const PERSON: StandInMapping = {
  standIn: 'Aliza Hunt',
  real: 'Priya Venkataraman',
  boundary: 'word',
  entity: 'PERSON',
};
const PART: StandInMapping = {
  standIn: 'Aliza',
  real: 'Priya',
  boundary: 'name',
  entity: 'PERSON',
};

const emptySource = (): StandInSource => ({
  version: 0,
  mappings: () => [],
  subscribe: () => () => undefined,
});

/** A lookup that knows `known` (by stand-in) and records what was asked. */
function fakeLookup(known: readonly StandInMapping[]) {
  const asked: string[] = [];
  const lookup = vi.fn((texts: readonly string[]) => {
    asked.push(...texts);
    return Promise.resolve(
      texts.map(
        (text) =>
          known.find((m) => m.standIn.toLowerCase() === text.toLowerCase()) ??
          null,
      ),
    );
  });
  return { lookup, asked };
}

/** Lets the observer, the lookup and the animation frame run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const controllers: AbortController[] = [];
afterEach(() => {
  for (const controller of controllers.splice(0)) controller.abort();
  document.body.replaceChildren();
});

function start(
  surfaces: typeof CHATGPT_TITLES,
  lookup: (
    texts: readonly string[],
  ) => Promise<(StandInMapping | 'ambiguous' | null)[]>,
) {
  const controller = new AbortController();
  controllers.push(controller);
  return startTitleRestorer({
    surfaces,
    source: emptySource(),
    lookup,
    signal: controller.signal,
    root: document.documentElement,
  });
}

/** A ChatGPT sidebar row as in the owner's snapshot (active row). */
function chatgptRow(id: string, title: string): HTMLElement {
  const group = document.createElement('div');
  group.setAttribute('data-sidebar-archive-chatgpt-id', id);
  group.setAttribute('aria-label', title);
  group.setAttribute('role', 'group');
  group.setAttribute('aria-current', 'page');
  const link = document.createElement('a');
  link.setAttribute('data-interactive-row-link', 'true');
  link.setAttribute('aria-label', title);
  link.setAttribute('href', `/c/${id}`);
  const span = document.createElement('span');
  span.setAttribute('data-thread-title', 'true');
  const inner = document.createElement('span');
  inner.textContent = title;
  span.append(inner);
  link.append(span);
  group.append(link);
  return group;
}

describe('chat titles (P8.4 part B)', () => {
  it('restores a ChatGPT row: text and aria-labels, never the link or ID', async () => {
    const { lookup } = fakeLookup([PERSON]);
    start(CHATGPT_TITLES, lookup);
    const row = chatgptRow('c-1', 'Reference for Aliza Hunt');
    document.body.append(row);
    await settle();
    expect(row.querySelector('[data-thread-title]')?.textContent).toBe(
      'Reference for Priya Venkataraman',
    );
    expect(row.getAttribute('aria-label')).toBe(
      'Reference for Priya Venkataraman',
    );
    expect(row.querySelector('a')?.getAttribute('aria-label')).toBe(
      'Reference for Priya Venkataraman',
    );
    expect(row.querySelector('a')?.getAttribute('href')).toBe('/c/c-1');
    expect(row.getAttribute('data-sidebar-archive-chatgpt-id')).toBe('c-1');
  });

  it('restores rows rendered later and rows rendered again, asking once', async () => {
    const { lookup } = fakeLookup([PERSON]);
    start(CHATGPT_TITLES, lookup);
    const list = document.createElement('div');
    list.textContent = 'Loading chats';
    document.body.append(list);
    await settle();
    list.replaceChildren(chatgptRow('c-1', 'Reference for Aliza Hunt'));
    await settle();
    list.replaceChildren(chatgptRow('c-1', 'Reference for Aliza Hunt'));
    await settle();
    expect(list.textContent).toBe('Reference for Priya Venkataraman');
    expect(
      lookup.mock.calls
        .flatMap(([texts]) => texts)
        .filter((text) => text === 'Aliza Hunt'),
    ).toHaveLength(1);
  });

  it("restores claude.ai's row tooltip, menu label and header, and a lone first name", async () => {
    const { lookup } = fakeLookup([PERSON, PART]);
    start(CLAUDE_TITLES, lookup);
    const row = document.createElement('li');
    row.setAttribute('data-row', '');
    row.setAttribute('data-row-key', 'chat:k-1');
    row.setAttribute('data-tip', 'Recalling details about Aliza');
    const link = document.createElement('a');
    link.setAttribute('data-row-main-button', 'true');
    link.setAttribute('href', '/chat/k-1');
    const span = document.createElement('span');
    span.textContent = 'Recalling details about Aliza';
    link.append(span);
    const more = document.createElement('button');
    more.setAttribute('data-action', 'row');
    more.setAttribute(
      'aria-label',
      'More options for Recalling details about Aliza',
    );
    row.append(link, more);
    const header = document.createElement('header');
    header.setAttribute('data-testid', 'chat-header');
    const name = document.createElement('button');
    name.setAttribute('data-action', 'name');
    name.setAttribute('aria-label', 'Colleague Aliza Hunt, rename chat');
    name.textContent = 'Colleague Aliza Hunt';
    header.append(name);
    document.body.append(row, header);
    await settle();
    expect(span.textContent).toBe('Recalling details about Priya');
    expect(row.getAttribute('data-tip')).toBe('Recalling details about Priya');
    expect(more.getAttribute('aria-label')).toBe(
      'More options for Recalling details about Priya',
    );
    expect(row.getAttribute('data-row-key')).toBe('chat:k-1');
    expect(name.textContent).toBe('Colleague Priya Venkataraman');
    expect(name.getAttribute('aria-label')).toBe(
      'Colleague Priya Venkataraman, rename chat',
    );
  });

  it('leaves editable surfaces and unknown or ambiguous titles alone', async () => {
    const lookup = vi.fn((texts: readonly string[]) =>
      Promise.resolve(texts.map(() => 'ambiguous' as const)),
    );
    start(CHATGPT_TITLES, lookup);
    const row = chatgptRow('c-2', 'Reference for Aliza Hunt');
    const input = document.createElement('input');
    input.setAttribute('aria-label', 'Reference for Aliza Hunt');
    document.body.append(row, input);
    await settle();
    expect(row.textContent).toBe('Reference for Aliza Hunt');
    expect(input.getAttribute('aria-label')).toBe('Reference for Aliza Hunt');
  });

  it('forgets title values after a reset (values deleted)', async () => {
    const { lookup } = fakeLookup([PERSON]);
    const restorer = start(CHATGPT_TITLES, lookup);
    document.body.append(chatgptRow('c-3', 'Reference for Aliza Hunt'));
    await settle();
    expect(restorer.isKnown('aliza hunt')).toBe(true);
    restorer.reset();
    expect(restorer.isKnown('Aliza Hunt')).toBe(false);
  });
});

describe('element edges in collected text', () => {
  it('marks where sibling spans meet, not formatting inside a word', () => {
    const line = document.createElement('div');
    const label = document.createElement('span');
    const word = document.createElement('span');
    word.textContent = 'Updated memory';
    label.append(word);
    const meta = document.createElement('span');
    meta.textContent = 'aliza-hunt.md';
    line.append(label, meta);
    const collected = collect(line);
    expect(collected.text).toBe('Updated memoryaliza-hunt.md');
    expect([...collected.edges]).toEqual(['Updated memory'.length]);

    const formatted = document.createElement('p');
    const bold = document.createElement('b');
    bold.textContent = 'Long';
    formatted.append(bold, 'er');
    expect([...collect(formatted).edges]).toEqual([]);
  });
});
