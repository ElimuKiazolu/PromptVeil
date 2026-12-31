import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  claudeNetRules,
  completionTexts,
  conversationIdFromUrl,
  createClaudeAdapter,
} from '@/src/adapters/claude.ts';
import { AdapterError, type Composer } from '@/src/adapters/types.ts';
import { sendEventComposer } from '@/src/content/send-events.ts';

// Sanitised claude.ai snapshots (6–8 Dec 2026): IDs, styles and text
// replaced, ProseMirror classes kept.
const fixture = (name: string): string =>
  readFileSync(resolve(`tests/fixtures/sites/claude/${name}.html`), 'utf8');

/** Loads snapshots into the body without innerHTML. */
function load(...names: string[]): void {
  const nodes: Node[] = [];
  for (const name of names) {
    const parsed = new DOMParser().parseFromString(fixture(name), 'text/html');
    nodes.push(
      ...Array.from(parsed.body.childNodes, (node) =>
        document.importNode(node, true),
      ),
    );
  }
  document.body.replaceChildren(...nodes);
}

function main(): Composer {
  const composer = createClaudeAdapter().getMainComposer();
  if (!composer) throw new Error('no main composer');
  return composer;
}

function setParagraphs(editor: HTMLElement, lines: string[]): void {
  editor.replaceChildren(
    ...lines.map((line) => {
      const p = document.createElement('p');
      p.textContent = line;
      return p;
    }),
  );
}

afterEach(() => {
  Reflect.deleteProperty(document, 'execCommand');
  document.body.replaceChildren();
});

describe('claude.ai conversation IDs', () => {
  it('reads /chat/<uuid> and leaves new chats pending', () => {
    const id = '0f1e2d3c-4b5a-4697-8877-665544332211';
    expect(conversationIdFromUrl(new URL(`https://claude.ai/chat/${id}`))).toBe(
      id,
    );
    expect(
      conversationIdFromUrl(
        new URL(`https://claude.ai/project/abc/chat/${id.toUpperCase()}`),
      ),
    ).toBe(id);
    for (const path of ['/new', '/', '/chat/not-an-id', '/recents']) {
      expect(conversationIdFromUrl(new URL(`https://claude.ai${path}`))).toBe(
        null,
      );
    }
  });
});

describe('claude.ai composer', () => {
  it('finds the tiptap editor and the Send button of a new chat', () => {
    load('composer');
    const composer = main();
    expect(composer.getEditor()?.getAttribute('data-testid')).toBe(
      'chat-input',
    );
    expect(composer.getSendButton()?.getAttribute('data-testid')).toBe(
      'chat-input-send',
    );
    expect(composer.readPrompt()).toBe('');
    // Disabled while the editor is empty.
    expect(() => {
      composer.triggerSend();
    }).toThrow(new AdapterError('send-button-disabled'));
  });

  it('reads paragraphs and sends through the enabled button', () => {
    load('composer');
    const composer = main();
    const editor = composer.getEditor();
    if (!editor) throw new Error('no editor');
    setParagraphs(editor, ['First line', 'Second line']);
    expect(composer.readPrompt()).toBe('First line\nSecond line');
    const button = composer.getSendButton();
    if (!(button instanceof HTMLButtonElement)) throw new Error('no button');
    button.disabled = false;
    const click = vi.fn();
    button.addEventListener('click', click);
    composer.triggerSend();
    expect(click).toHaveBeenCalledOnce();
  });

  it('writes through the editing command and checks the read-back', async () => {
    load('composer');
    const composer = main();
    const editor = composer.getEditor();
    if (!editor) throw new Error('no editor');
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: vi.fn((_command: string, _ui?: boolean, value?: string) => {
        setParagraphs(editor, (value ?? '').split('\n'));
        return true;
      }),
    });
    await composer.writePrompt('Masked\ntext');
    expect(composer.readPrompt()).toBe('Masked\ntext');
  });

  it('refuses to send while a reply streams: the Stop button is in the slot', () => {
    load('composer-streaming');
    expect(() => {
      main().triggerSend();
    }).toThrow(new AdapterError('send-button-stop'));
  });

  it('turns Enter in the editor and a click on Send into sends', () => {
    load('composer');
    const adapter = createClaudeAdapter();
    const composer = adapter.getMainComposer();
    const editor = composer?.getEditor();
    const button = composer?.getSendButton();
    if (!editor || !button) throw new Error('composer parts missing');
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
    Object.defineProperty(enter, 'target', { value: editor });
    expect(sendEventComposer(adapter, enter)?.kind).toBe('main');
    const click = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(click, 'target', { value: button });
    expect(sendEventComposer(adapter, click)?.kind).toBe('main');
    const shift = new KeyboardEvent('keydown', {
      key: 'Enter',
      shiftKey: true,
    });
    Object.defineProperty(shift, 'target', { value: editor });
    expect(sendEventComposer(adapter, shift)).toBeNull();
  });
});

describe('claude.ai edit box', () => {
  function editParts() {
    load('edit-box');
    const adapter = createClaudeAdapter();
    const area = document.querySelector('textarea');
    if (!area) throw new Error('no textarea');
    return { adapter, area };
  }

  it('is a textarea composer whose send button is Save, never Cancel', () => {
    const { adapter, area } = editParts();
    area.value = 'Edited prompt';
    const composer = adapter.composerFor(area);
    expect(composer?.kind).toBe('edit');
    expect(composer?.readPrompt()).toBe('Edited prompt');
    const save = composer?.getSendButton();
    expect(save?.hasAttribute('data-cds-ghost')).toBe(false);
    expect(save?.textContent).toContain('Save');
    // Save is disabled until the text changes.
    expect(() => composer?.triggerSend()).toThrow(
      new AdapterError('send-button-disabled'),
    );
  });

  it('treats a click on Save as a send of the edit box', () => {
    const { adapter, area } = editParts();
    const save = adapter.composerFor(area)?.getSendButton();
    if (!save) throw new Error('no save');
    const click = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(click, 'target', { value: save });
    expect(sendEventComposer(adapter, click)?.kind).toBe('edit');
    const cancel = document.querySelector('button[data-cds-ghost]');
    const other = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(other, 'target', { value: cancel });
    expect(sendEventComposer(adapter, other)).toBeNull();
  });

  it('writes the textarea through the editing command', async () => {
    const { adapter, area } = editParts();
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: vi.fn((_command: string, _ui?: boolean, value?: string) => {
        area.value = value ?? '';
        return true;
      }),
    });
    await adapter.composerFor(area)?.writePrompt('Masked edit');
    expect(area.value).toBe('Masked edit');
  });

  it('is not a composer when the message is not being edited', () => {
    load('user-message');
    const adapter = createClaudeAdapter();
    const message = document.querySelector('[data-cds="UserMessage"]');
    expect(adapter.composerFor(message)).toBeNull();
  });
});

describe('claude.ai messages', () => {
  it('finds user and assistant messages and the reply-complete signal', () => {
    load('user-message', 'reply');
    const adapter = createClaudeAdapter();
    const containers = adapter.getMessageContainers();
    expect(containers).toHaveLength(2);
    const [user, reply] = containers;
    if (!user || !reply) throw new Error('messages missing');
    expect(adapter.isAssistantMessage(user)).toBe(false);
    expect(adapter.isAssistantMessage(reply)).toBe(true);
    expect(adapter.isReplyComplete(reply)).toBe(true);
    reply.setAttribute('data-is-streaming', 'true');
    expect(adapter.isReplyComplete(reply)).toBe(false);
    const link = reply.querySelector('a');
    if (!link) throw new Error('no link');
    expect(adapter.getMessageContainer(link)).toBe(reply);
  });

  it('treats the document panel as a card editor, never the composer', () => {
    load('composer', 'doc-panel');
    const adapter = createClaudeAdapter();
    const doc = document.querySelector('article [contenteditable="true"]');
    if (!(doc instanceof HTMLElement)) throw new Error('no document');
    expect(adapter.cardEditorFor(doc)).toBe(doc);
    expect(adapter.readCardText(doc)).toContain(
      'A short paragraph of the document.',
    );
    expect(adapter.cardEditorFor(main().getEditor())).toBeNull();
  });
});

describe('claude.ai email drafts (owner capture, 31 Dec 2026)', () => {
  it('finds the draft by its send control and reads the subject and body fields', () => {
    load('email-draft', 'composer');
    const drafts = createClaudeAdapter().draftCards(document);
    expect(drafts).toHaveLength(1);
    const [draft] = drafts;
    expect(draft?.sendVia).toBe('Gmail');
    expect(draft?.element.querySelector('[data-cds="Tabs"]')).not.toBeNull();
    expect(draft?.text).toBe(
      'Subject: Lunch on Friday\n\nHi Robin,\n\nWould you like to join me for lunch on Friday at Harlow Freight? Reply to robin.e@example.org.\n\nBest, Sam',
    );
  });

  it('reads what the fields hold now (an edited draft)', () => {
    load('email-draft');
    const body = document.querySelector<HTMLTextAreaElement>(
      'textarea[data-copy-as-text="true"]',
    );
    if (body === null) throw new Error('no body field');
    body.value = 'Hi Robin, see you Friday.';
    expect(createClaudeAdapter().draftCards(document)[0]?.text).toBe(
      'Subject: Lunch on Friday\n\nHi Robin, see you Friday.',
    );
  });

  it('finds a draft without tabs, a split button or a recipient field', () => {
    load('email-draft');
    // The same draft drawn plainly: the fields' block and a bare
    // "Send via Gmail" button, no tabs wrapper and no subject row.
    const tabs = document.querySelector('[data-cds="Tabs"]');
    const body = document.querySelector('textarea[data-copy-as-text="true"]');
    const split = document.querySelector('[data-cds="SplitDropdownButton"]');
    const send = split?.querySelector('button');
    if (!tabs || !body || !split || !send) throw new Error('fixture changed');
    tabs.replaceWith(body);
    split.replaceWith(send);
    const drafts = createClaudeAdapter().draftCards(document);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.sendVia).toBe('Gmail');
    expect(drafts[0]?.text).toBe(
      'Hi Robin,\n\nWould you like to join me for lunch on Friday at Harlow Freight? Reply to robin.e@example.org.\n\nBest, Sam',
    );
  });

  it('finds every draft, in any reply, each with its own block', () => {
    load('email-draft');
    const message = document.querySelector('[data-cds="AssistantMessage"]');
    if (!message) throw new Error('fixture changed');
    // A later reply in the same chat (an in-page move to a new chat draws
    // its replies the same way).
    const later = message.cloneNode(true);
    if (!(later instanceof Element)) throw new Error('clone');
    const field = later.querySelector<HTMLTextAreaElement>(
      'textarea[data-copy-as-text="true"]',
    );
    if (!field) throw new Error('fixture changed');
    field.value = 'Hi Robin, see you Friday.';
    message.after(later);
    const drafts = createClaudeAdapter().draftCards(document);
    expect(drafts.map((draft) => draft.text)).toEqual([
      expect.stringContaining('lunch on Friday at Harlow Freight'),
      'Subject: Lunch on Friday\n\nHi Robin, see you Friday.',
    ]);
    expect(drafts[0]?.element).not.toBe(drafts[1]?.element);
  });

  it('ignores a split button outside a reply and a reply without a draft', () => {
    load('reply', 'composer');
    const group = document.createElement('div');
    group.setAttribute('data-cds', 'SplitDropdownButton');
    document.body.append(group);
    expect(createClaudeAdapter().draftCards(document)).toEqual([]);
  });
});

describe('claude.ai request rules', () => {
  const url = (path: string, host = 'claude.ai') =>
    new URL(`https://${host}${path}`);

  it('knows the completion request and its prompt', () => {
    const path =
      '/api/organizations/org-1/chat_conversations/0f1e2d3c-4b5a-4697-8877-665544332211/completion';
    const endpoint = claudeNetRules.endpoints.find((e) =>
      e.matches(url(path), 'POST'),
    );
    expect(endpoint?.surface).toBe('message');
    expect(
      claudeNetRules.endpoints.some((e) =>
        e.matches(url(path.replace('completion', 'retry_completion')), 'POST'),
      ),
    ).toBe(true);
    expect(
      claudeNetRules.endpoints.some((e) => e.matches(url(path), 'GET')),
    ).toBe(false);
    expect(
      completionTexts({ prompt: 'Hello there', timezone: 'UTC', model: 'm' }),
    ).toEqual(['Hello there']);
    expect(completionTexts({ timezone: 'UTC' })).toBeNull();
  });

  it('checks every write to claude.ai and its subdomains, nothing else', () => {
    expect(claudeNetRules.isFirstPartyWrite(url('/api/x'), 'PUT')).toBe(true);
    expect(
      claudeNetRules.isFirstPartyWrite(url('/x', 'api.claude.ai'), 'POST'),
    ).toBe(true);
    expect(claudeNetRules.isFirstPartyWrite(url('/api/x'), 'GET')).toBe(false);
    expect(
      claudeNetRules.isFirstPartyWrite(url('/x', 'claude.ai.example'), 'POST'),
    ).toBe(false);
  });
});
