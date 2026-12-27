import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  conversationIdFromUrl,
  createGeminiAdapter,
  geminiNetRules,
} from '@/src/adapters/gemini.ts';
import { AdapterError, type Composer } from '@/src/adapters/types.ts';
import { sendEventComposer } from '@/src/content/send-events.ts';

// Sanitised gemini.google.com snapshots (6 Dec 2026): Angular attributes,
// tracking data, styles and IDs removed or replaced; classes kept.
const fixture = (name: string): string =>
  readFileSync(resolve(`tests/fixtures/sites/gemini/${name}.html`), 'utf8');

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
  const composer = createGeminiAdapter().getMainComposer();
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
  if (document.defaultView) {
    Reflect.deleteProperty(document.defaultView, 'DataTransfer');
    Reflect.deleteProperty(document.defaultView, 'ClipboardEvent');
  }
  document.body.replaceChildren();
});

describe('Gemini conversation IDs', () => {
  it('reads /app/<id> (also for another account) and leaves new chats pending', () => {
    const at = (path: string) =>
      conversationIdFromUrl(new URL(`https://gemini.google.com${path}`));
    expect(at('/app/589397c3009050a4')).toBe('589397c3009050a4');
    expect(at('/u/1/app/589397C3009050A4')).toBe('589397c3009050a4');
    for (const path of [
      '/app',
      '/',
      '/app/not-an-id',
      '/gem/abc/123',
      '/app/1234',
    ]) {
      expect(at(path)).toBeNull();
    }
  });
});

describe('Gemini composer', () => {
  it('finds the Quill editor (not its clipboard) and reads its paragraphs', () => {
    load('composer-with-text');
    const composer = main();
    const editor = composer.getEditor();
    expect(editor?.classList.contains('ql-editor')).toBe(true);
    expect(composer.readPrompt()).toBe('hi');
    if (!editor) throw new Error('no editor');
    setParagraphs(editor, ['First line', 'Second line']);
    expect(composer.readPrompt()).toBe('First line\nSecond line');
  });

  it('reads an empty editor as empty', () => {
    load('composer');
    expect(main().readPrompt()).toBe('');
  });

  it('sends through the Send button', () => {
    load('composer-with-text');
    const composer = main();
    const button = composer.getSendButton();
    expect(button?.closest('.send-button.submit')).not.toBeNull();
    const click = vi.fn();
    button?.addEventListener('click', click);
    composer.triggerSend();
    expect(click).toHaveBeenCalledOnce();
  });

  it('refuses the Stop button while a reply streams', () => {
    load('composer-streaming');
    expect(() => {
      main().triggerSend();
    }).toThrow(new AdapterError('send-button-stop'));
  });

  it('has no Send button in an empty composer', () => {
    load('composer');
    expect(() => {
      main().triggerSend();
    }).toThrow(new AdapterError('send-button-missing'));
  });

  it('writes through the editing command and checks the read-back', async () => {
    load('composer-with-text');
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

  it('rejects a write the editor changed', async () => {
    load('composer-with-text');
    const composer = main();
    const editor = composer.getEditor();
    if (!editor) throw new Error('no editor');
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: vi.fn(() => {
        setParagraphs(editor, ['something else']);
        return true;
      }),
    });
    await expect(composer.writePrompt('Masked')).rejects.toThrow(
      new AdapterError('write-mismatch'),
    );
  });

  it('turns Enter in the editor and a click on Send into sends', () => {
    load('composer-with-text');
    const adapter = createGeminiAdapter();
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
  });
});

describe('Gemini edit box', () => {
  it('is an edit composer whose send button is Update, never Cancel', () => {
    load('edit-box');
    const adapter = createGeminiAdapter();
    const editor = document.querySelector<HTMLElement>('.edit-mode .ql-editor');
    if (!editor) throw new Error('no editor');
    const composer = adapter.composerFor(editor);
    expect(composer?.kind).toBe('edit');
    expect(composer?.readPrompt()).toContain('Create a short list.');
    const update = composer?.getSendButton();
    expect(update?.closest('.update-button')).not.toBeNull();
    const click = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(click, 'target', { value: update });
    expect(sendEventComposer(adapter, click)?.kind).toBe('edit');
    const cancel = document.querySelector('.cancel-button button');
    const other = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(other, 'target', { value: cancel });
    expect(sendEventComposer(adapter, other)).toBeNull();
  });

  it('is not a composer when the message is not being edited', () => {
    load('user-message');
    const adapter = createGeminiAdapter();
    expect(
      adapter.composerFor(document.querySelector('.user-query-container')),
    ).toBeNull();
  });
});

describe('Gemini messages', () => {
  it('finds prompts and replies, and the reply-complete signal', () => {
    load('user-message', 'reply-with-email');
    const adapter = createGeminiAdapter();
    const containers = adapter.getMessageContainers();
    expect(containers).toHaveLength(2);
    const [user, reply] = containers;
    if (!user || !reply) throw new Error('messages missing');
    expect(adapter.isAssistantMessage(user)).toBe(false);
    expect(adapter.isAssistantMessage(reply)).toBe(true);
    expect(adapter.isReplyComplete(reply)).toBe(true);
    reply.querySelector('.markdown')?.setAttribute('aria-busy', 'true');
    expect(adapter.isReplyComplete(reply)).toBe(false);
    const item = reply.querySelector('li');
    if (!item) throw new Error('no item');
    expect(adapter.getMessageContainer(item)).toBe(reply);
  });

  it('is not complete while the composer shows Stop', () => {
    load('reply', 'composer-streaming');
    const adapter = createGeminiAdapter();
    const [reply] = adapter.getMessageContainers();
    if (!reply) throw new Error('no reply');
    expect(adapter.isReplyComplete(reply)).toBe(false);
  });

  it('treats an editor inside a reply as a card editor, never the composer', () => {
    load('composer-with-text', 'reply');
    const adapter = createGeminiAdapter();
    const [reply] = adapter.getMessageContainers();
    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    editor.textContent = 'Canvas text';
    reply?.append(editor);
    expect(adapter.cardEditorFor(editor)).toBe(editor);
    expect(adapter.readCardText(editor)).toBe('Canvas text');
    expect(adapter.cardEditorFor(main().getEditor())).toBeNull();
  });

  it('reads the Canvas reply as a reply (its preview is a frame)', () => {
    load('special-surface');
    const adapter = createGeminiAdapter();
    const [reply] = adapter.getMessageContainers();
    expect(
      reply === undefined ? false : adapter.isAssistantMessage(reply),
    ).toBe(true);
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe(
      'about:blank',
    );
  });
});

describe('Gemini request rules', () => {
  const url = (path: string, host = 'gemini.google.com') =>
    new URL(`https://${host}${path}`);

  it('knows executeGraphqlStream as the message endpoint', () => {
    const send = url(
      '/v1/executeGraphqlStream',
      'geminiweb-pa.clients6.google.com',
    );
    expect(
      geminiNetRules.endpoints.find((e) => e.matches(send, 'POST'))?.surface,
    ).toBe('message');
    expect(geminiNetRules.endpoints.some((e) => e.matches(send, 'GET'))).toBe(
      false,
    );
    expect(
      geminiNetRules.endpoints.some((e) =>
        e.matches(url('/v1/executeGraphqlStream'), 'POST'),
      ),
    ).toBe(false);
  });

  it('checks writes to Gemini, its message host and its telemetry hosts', () => {
    const write = (path: string, host?: string) =>
      geminiNetRules.isFirstPartyWrite(url(path, host), 'POST');
    expect(write('/_/BardChatUi/data/batchexecute')).toBe(true);
    expect(
      write('/v1/executeGraphqlStream', 'geminiweb-pa.clients6.google.com'),
    ).toBe(true);
    expect(write('/log', 'play.google.com')).toBe(true);
    expect(write('/ccm/collect', 'www.google.com')).toBe(true);
    expect(write('/x', 'ogads-pa.clients6.google.com')).toBe(true);
    expect(write('/x', 'example.com')).toBe(false);
    expect(geminiNetRules.isFirstPartyWrite(url('/app'), 'GET')).toBe(false);
  });
});

describe('Gemini chat titles (P8.5)', () => {
  it('lists the row title and its menu label, never links or IDs', () => {
    // Sanitised from the owner's snapshot (26 Dec 2026); titles made up.
    load('sidebar');
    const surfaces = createGeminiAdapter().titleSurfaces;
    if (surfaces === undefined) throw new Error('no title surfaces');
    const texts = surfaces.text.flatMap((selector) =>
      Array.from(document.querySelectorAll(selector), (el) => el.tagName),
    );
    expect(texts).toEqual(['BDI', 'BDI']);
    const labelled = surfaces.attributes.flatMap(({ selector, attribute }) =>
      Array.from(
        document.querySelectorAll(selector),
        (el) => el.getAttribute(attribute) ?? '',
      ),
    );
    expect(labelled).toEqual([
      'More options for Note for Kai Hale',
      'More options for Rota notes',
    ]);
    expect(
      surfaces.attributes.every(
        ({ attribute }) => attribute !== ('href' as string),
      ),
    ).toBe(true);
  });
});

describe('Gemini redesign (27 Dec 2026)', () => {
  it('finds the Lexical composer in its form and reads its paragraphs', () => {
    load('composer-text-2026-12');
    const composer = main();
    expect(composer.kind).toBe('main');
    expect(composer.getEditor()?.getAttribute('data-test-id')).toBe(
      'prompt-input',
    );
    expect(composer.readPrompt()).toBe(
      'Plan the rota for next week.\nKeep it short.',
    );
  });

  it('reads an empty composer as empty and has no Send button there', () => {
    load('composer-2026-12');
    const composer = main();
    expect(composer.readPrompt()).toBe('');
    expect(() => {
      composer.triggerSend();
    }).toThrow(new AdapterError('send-button-missing'));
  });

  it('sends through Send and refuses Stop while a reply is written', () => {
    load('composer-text-2026-12');
    const composer = main();
    const click = vi.fn();
    composer.getSendButton()?.addEventListener('click', click);
    composer.triggerSend();
    expect(click).toHaveBeenCalledOnce();
    // The Send button is replaced by Stop: the site is still answering.
    load('composer-streaming-2026-12');
    expect(() => {
      main().triggerSend();
    }).toThrow(new AdapterError('send-button-stop'));
    const stop = document.querySelector('[data-test-id="stop-button"]');
    const adapter = createGeminiAdapter();
    const press = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(press, 'target', { value: stop });
    // A click on Stop is in the composer but never a send.
    expect(sendEventComposer(adapter, press)).toBeNull();
  });

  /** DataTransfer and ClipboardEvent, which jsdom does not have. */
  class FakeDataTransfer {
    private readonly items = new Map<string, string>();
    setData(format: string, value: string): void {
      this.items.set(format, value);
    }
    getData(format: string): string {
      return this.items.get(format) ?? '';
    }
  }
  class FakeClipboardEvent extends Event {
    readonly clipboardData: FakeDataTransfer | null;
    constructor(
      type: string,
      init: EventInit & { clipboardData?: FakeDataTransfer } = {},
    ) {
      super(type, init);
      this.clipboardData = init.clipboardData ?? null;
    }
  }
  const withClipboard = (): void => {
    const view = document.defaultView;
    if (!view) throw new Error('no window');
    for (const [name, value] of [
      ['DataTransfer', FakeDataTransfer],
      ['ClipboardEvent', FakeClipboardEvent],
    ] as const) {
      Object.defineProperty(view, name, { configurable: true, value });
    }
  };

  /**
   * A stand-in for Lexical as live (27 Dec 2026): it applies beforeinput
   * events and pastes to its own model (select-all replaced as a whole) and
   * puts its text back after anything else changes the DOM, as after
   * execCommand. The prompt Gemini sends follows pastes only: a dispatched
   * beforeinput changes what is shown, not what is sent.
   */
  function fakeLexical(editor: HTMLElement): {
    events: string[];
    sent: () => string;
  } {
    let model = ['Plan the rota for next week.', 'Keep it short.'];
    let prompt = model.join('\n');
    let replaceAll = false;
    const events: string[] = [];
    const render = (): void => {
      setParagraphs(editor, model);
    };
    document.addEventListener('selectionchange', () => {
      replaceAll = true;
    });
    const take = (): void => {
      if (replaceAll) {
        model = [''];
        replaceAll = false;
      }
    };
    editor.addEventListener('beforeinput', (event) => {
      events.push(event.inputType);
      event.preventDefault();
      take();
      const last = model.length - 1;
      if (event.inputType === 'insertText') {
        model[last] = `${model[last] ?? ''}${event.data ?? ''}`;
      } else if (event.inputType === 'insertParagraph') {
        model.push('');
      } else if (event.inputType === 'deleteContentBackward') {
        model = [''];
        prompt = '';
      }
      render();
    });
    editor.addEventListener('paste', (event) => {
      events.push('paste');
      event.preventDefault();
      take();
      const transfer: unknown = Reflect.get(event, 'clipboardData');
      const data =
        transfer instanceof FakeDataTransfer
          ? transfer.getData('text/plain')
          : '';
      const lines = data.split('\n');
      model[model.length - 1] = `${model.at(-1) ?? ''}${lines[0] ?? ''}`;
      model.push(...lines.slice(1));
      prompt = model.join('\n');
      render();
    });
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: vi.fn(() => {
        events.push('execCommand');
        render();
        return true;
      }),
    });
    return { events, sent: () => prompt };
  }

  it('writes the text as one paste, so the prompt Gemini sends is the one written', async () => {
    withClipboard();
    load('composer-text-2026-12');
    const composer = main();
    const editor = composer.getEditor();
    if (!editor) throw new Error('no editor');
    const { events, sent } = fakeLexical(editor);
    await composer.writePrompt('Masked\n\ntext');
    expect(composer.readPrompt()).toBe('Masked\n\ntext');
    expect(sent()).toBe('Masked\n\ntext');
    expect(events).toEqual(['paste']);
    await composer.writePrompt('');
    expect(composer.readPrompt()).toBe('');
  });

  it('fails the write when the editor does not take the paste', async () => {
    withClipboard();
    load('composer-text-2026-12');
    const composer = main();
    // No editor handler: the text stays as typed, so the read-back differs.
    await expect(composer.writePrompt('Masked')).rejects.toThrow(
      new AdapterError('write-mismatch'),
    );
  });

  it('turns Enter in the editor and a click on Send into sends', () => {
    load('composer-text-2026-12');
    const adapter = createGeminiAdapter();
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
  });

  it('edits in a textarea whose send button is Update, never Cancel', () => {
    load('edit-2026-12');
    const adapter = createGeminiAdapter();
    const area = document.querySelector('textarea');
    const composer = adapter.composerFor(area);
    expect(composer?.kind).toBe('edit');
    expect(composer?.readPrompt()).toBe('Create a short list.');
    const update = composer?.getSendButton();
    expect(update?.getAttribute('data-testid')).toBe('user-turn-edit-submit');
    const click = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(click, 'target', { value: update });
    expect(sendEventComposer(adapter, click)?.kind).toBe('edit');
    const cancel = document.querySelector(
      '[data-testid="user-turn-edit-cancel"]',
    );
    const other = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(other, 'target', { value: cancel });
    expect(sendEventComposer(adapter, other)).toBeNull();
  });

  it('finds prompts and replies; a reply is complete once settled with no Stop', () => {
    load('conversation-2026-12', 'composer-2026-12');
    const adapter = createGeminiAdapter();
    const containers = adapter.getMessageContainers();
    expect(containers).toHaveLength(2);
    const [user, reply] = containers;
    if (!user || !reply) throw new Error('messages missing');
    expect(adapter.isAssistantMessage(user)).toBe(false);
    expect(adapter.isAssistantMessage(reply)).toBe(true);
    expect(adapter.composerFor(user)).toBeNull();
    expect(adapter.isReplyComplete(reply)).toBe(true);
    const item = reply.querySelector('li');
    if (!item) throw new Error('no item');
    expect(adapter.getMessageContainer(item)).toBe(reply);
    reply.setAttribute('data-turn-status', 'streaming');
    expect(adapter.isReplyComplete(reply)).toBe(false);
    reply.setAttribute('data-turn-status', 'settled');
    load('conversation-2026-12', 'composer-streaming-2026-12');
    const [, again] = createGeminiAdapter().getMessageContainers();
    if (!again) throw new Error('no reply');
    expect(createGeminiAdapter().isReplyComplete(again)).toBe(false);
  });

  it('lists the sidebar row titles under bard-sidenav, never links or IDs', () => {
    load('sidebar-2026-12');
    const surfaces = createGeminiAdapter().titleSurfaces;
    if (surfaces === undefined) throw new Error('no title surfaces');
    const texts = surfaces.text.flatMap((selector) =>
      Array.from(document.querySelectorAll(selector), (el) => el.textContent),
    );
    expect(texts).toEqual(['Note for Kai Hale', 'Rota notes']);
    const labelled = surfaces.attributes.flatMap(({ selector, attribute }) =>
      Array.from(
        document.querySelectorAll(selector),
        (el) => el.getAttribute(attribute) ?? '',
      ),
    );
    expect(labelled).toEqual([
      'More options for Note for Kai Hale',
      'More options for Rota notes',
    ]);
  });
});
