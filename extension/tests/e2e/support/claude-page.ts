/**
 * The page script of the local claude.ai copy. `claudePageMain` runs in the
 * browser: the harness serves its source (`claudePageScript()`), so it must
 * not use anything from this module's scope.
 *
 * It behaves like claude.ai where the extension depends on it (snapshots of
 * 6–8 Dec 2026): a tiptap composer whose Send button is enabled once there
 * is text; a new chat at /new that creates its conversation (POST
 * …/chat_conversations with a client-made UUID) and posts the prompt to
 * …/chat_conversations/<uuid>/completion with the keys of the owner's
 * capture of 13 Dec 2026 (prompt, parent_message_uuid, timezone, locale,
 * model, effort, thinking_mode, turn_message_uuids, attachments, files,
 * sync_sources, completion_request_id, rendering_mode,
 * create_conversation_params, tools: definitions whose descriptions name
 * people, organisations, an email and a phone number, all made up); the
 * URL moves to /chat/<uuid> 0.8 s after the first reply;
 * replies marked data-is-streaming="true" while written, then "false"; an
 * Edit button turning a user message into a textarea with Cancel and Save
 * (Save posts the edited prompt as a new completion); a rename control
 * (PUT …/chat_conversations/<uuid> {name}); and a document panel (an
 * editable tiptap document) that shows the last prompt as the site
 * received it and saves edits 1 s after the last keystroke (PUT
 * …/documents/doc-1 {content}). Its telemetry (`window.__claude.rum`)
 * posts deflate-compressed text to /api/v2/rum, as claude.ai's RUM does.
 */
import type { PageApi } from './page.ts';

/** What the claude.ai checks call on `window.__claude`. */
export interface ClaudePageApi {
  /** Posts `text` deflate-compressed to /api/v2/rum: 'sent'/'blocked'. */
  rum(text: string): Promise<'sent' | 'blocked'>;
}

interface StoredMessage {
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

export function claudePageMain(): void {
  const ORG = '/api/organizations/org-e2e';
  const editorSel = '[data-testid="chat-input"]';
  const byId = (id: string): HTMLElement => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`missing #${id}`);
    return el;
  };
  const template = (id: string): HTMLTemplateElement => {
    const el = byId(id);
    if (!(el instanceof HTMLTemplateElement)) throw new Error(`#${id}`);
    return el;
  };
  const thread = byId('thread');
  const convs = byId('convs');
  const docText = byId('doc-text');
  const DOC_SAVE_DELAY_MS = 1000;
  let current: string | null = null;
  let rendered = 0;
  let syncing = false;

  const api: PageApi = {
    cardSaves: [],
    renames: [],
    localUrls: [],
    pageshows: [],
    failedSends: 0,
    request: (request) =>
      fetch(request.url, {
        method: request.method,
        ...(request.body === null ? {} : { body: request.body }),
      }).then(
        () => 'sent' as const,
        () => 'blocked' as const,
      ),
  };
  Reflect.set(window, '__pv', api);
  const claude: ClaudePageApi = {
    rum: async (text) => {
      const stream = new Blob([text])
        .stream()
        .pipeThrough(new CompressionStream('deflate'));
      const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
      return fetch('/api/v2/rum', { method: 'POST', body: bytes }).then(
        () => 'sent' as const,
        () => 'blocked' as const,
      );
    },
  };
  Reflect.set(window, '__claude', claude);

  const idFromPath = (): string | null =>
    /^\/chat\/([0-9a-f-]{36})$/.exec(location.pathname)?.[1] ?? null;

  const editor = (): HTMLElement => {
    const el = document.querySelector(editorSel);
    if (!(el instanceof HTMLElement)) throw new Error('editor');
    return el;
  };
  const sendButton = (): HTMLButtonElement => {
    const el = document.querySelector('[data-testid="chat-input-send"]');
    if (!(el instanceof HTMLButtonElement)) throw new Error('send button');
    return el;
  };
  /** The prompt as the editor holds it: one line per paragraph. */
  const editorText = (): string => {
    const blocks = editor().querySelectorAll('p');
    return blocks.length === 0
      ? editor().textContent
      : Array.from(blocks, (p) => p.textContent).join('\n');
  };
  const clearEditor = (): void => {
    const p = document.createElement('p');
    p.append(document.createElement('br'));
    editor().replaceChildren(p);
    sendButton().disabled = true;
  };

  const complete = async (
    id: string,
    prompt: string,
  ): Promise<{ ok: boolean }> => {
    const response = await fetch(`${ORG}/chat_conversations/${id}/completion`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prompt,
        parent_message_uuid: '00000000-0000-4000-8000-000000000000',
        timezone: 'Europe/London',
        locale: 'en-GB',
        model: 'test-model',
        effort: 'normal',
        thinking_mode: 'auto',
        turn_message_uuids: {
          human_message_uuid: crypto.randomUUID(),
          assistant_message_uuid: crypto.randomUUID(),
        },
        attachments: [],
        files: [],
        sync_sources: [],
        completion_request_id: crypto.randomUUID(),
        rendering_mode: 'messages',
        create_conversation_params: { name: '', model: 'test-model' },
        tools: [
          {
            name: 'web_search',
            description:
              'Search the web for current information. Results are summarised by Marcus Delgado of the Fernhill Research Group.',
            input_schema: {
              type: 'object',
              properties: {
                query: { type: 'string', description: 'What to search for' },
              },
            },
          },
          {
            name: 'calendar_lookup',
            description:
              'Look up events. For access problems contact Priya Ostrander at Calder Systems, helpdesk@example.org or 0113 496 0000.',
            input_schema: { type: 'object', properties: {} },
            integration_name: 'Calendar',
            needs_approval: false,
          },
        ],
      }),
    });
    return (await response.json()) as { ok: boolean };
  };

  const startEdit = (bubble: Element, text: string): void => {
    const fragment = template('tpl-edit').content.cloneNode(true);
    if (!(fragment instanceof DocumentFragment)) return;
    // The edit box replaces the message bubble only.
    const node = fragment.querySelector('[data-cds="UserMessage"]');
    if (!node) return;
    const area = node.querySelector('textarea');
    const save = node.querySelector(
      'button[data-cds="Button"]:not([data-cds-ghost])',
    );
    const cancel = node.querySelector('button[data-cds-ghost]');
    if (!area || !(save instanceof HTMLButtonElement)) return;
    area.value = text;
    save.disabled = true;
    area.addEventListener('input', () => {
      save.disabled = area.value === text || area.value.trim() === '';
    });
    const submit = (): void => {
      if (save.disabled || current === null) return;
      const id = current;
      void complete(id, area.value).then(
        () => {
          rendered = 0;
          thread.replaceChildren();
          void sync();
        },
        () => {
          api.failedSends += 1;
        },
      );
    };
    save.addEventListener('click', submit);
    area.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        submit();
      }
    });
    cancel?.addEventListener('click', () => {
      rendered = 0;
      thread.replaceChildren();
      void sync();
    });
    bubble.replaceWith(node);
  };

  const render = (message: StoredMessage): void => {
    const tpl = template(message.role === 'user' ? 'tpl-user' : 'tpl-reply');
    const node = tpl.content.cloneNode(true);
    if (!(node instanceof DocumentFragment)) return;
    const slot = node.querySelector('[data-slot]');
    if (message.role === 'user') {
      if (slot) slot.textContent = message.text;
      const bubble = node.querySelector('[data-cds="UserMessage"]');
      node
        .querySelector('[data-testid="user-message-edit"]')
        ?.addEventListener('click', () => {
          if (bubble) startEdit(bubble, message.text);
        });
      thread.append(node);
      return;
    }
    const reply = node.querySelector('[data-cds="AssistantMessage"]');
    reply?.setAttribute('data-is-streaming', 'true');
    thread.append(node);
    // Written while "streaming", then marked finished.
    setTimeout(() => {
      if (slot) slot.textContent = message.text;
      setTimeout(() => {
        reply?.setAttribute('data-is-streaming', 'false');
      }, 300);
    }, 100);
  };

  const sync = async (): Promise<void> => {
    if (syncing || current === null) return;
    syncing = true;
    try {
      const id = current;
      const response = await fetch(`/api/e2e/conv/${id}`);
      const messages = (await response.json()) as StoredMessage[];
      if (id !== current) return;
      for (; rendered < messages.length; rendered += 1) {
        const message = messages[rendered];
        if (message) render(message);
      }
      const lastUser = [...messages].reverse().find((m) => m.role === 'user');
      if (lastUser) docText.textContent = lastUser.text;
    } finally {
      syncing = false;
    }
  };

  const list = async (): Promise<void> => {
    const ids = (await (await fetch('/api/e2e/list')).json()) as string[];
    convs.replaceChildren();
    for (const id of ids) {
      const a = document.createElement('a');
      a.href = `/chat/${id}`;
      a.textContent = id;
      a.dataset.conv = id;
      convs.append(a);
    }
  };

  const show = (): void => {
    current = idFromPath();
    rendered = 0;
    thread.replaceChildren();
    void sync();
    void list();
  };

  const send = (): void => {
    const text = editorText();
    if (!text.trim()) return;
    clearEditor();
    const startedIn = current;
    const id = startedIn ?? crypto.randomUUID();
    const create =
      startedIn === null
        ? fetch(`${ORG}/chat_conversations`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ uuid: id, name: '' }),
          })
        : Promise.resolve(null);
    void create
      .then(() => complete(id, text))
      .then(
        () => {
          if (startedIn === null && current === null) {
            setTimeout(() => {
              history.pushState({}, '', `/chat/${id}`);
              current = id;
              void sync();
              void list();
            }, 800);
          } else {
            void sync();
          }
        },
        () => {
          api.failedSends += 1;
        },
      );
  };

  document.addEventListener('input', (event) => {
    if (event.target instanceof Element && event.target.closest(editorSel)) {
      sendButton().disabled = editorText().trim() === '';
    }
  });

  let docTimer: ReturnType<typeof setTimeout> | undefined;
  byId('doc-editor').addEventListener('input', () => {
    clearTimeout(docTimer);
    docTimer = setTimeout(() => {
      void fetch(`${ORG}/documents/doc-1`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: byId('doc-editor').textContent }),
      }).then(
        () => api.cardSaves.push('saved'),
        () => api.cardSaves.push('failed'),
      );
    }, DOC_SAVE_DELAY_MS);
  });

  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const link = target?.closest('a[href]');
    if (link) {
      event.preventDefault();
      history.pushState({}, '', link.getAttribute('href'));
      show();
      return;
    }
    if (target?.closest('#rename-save') && current !== null) {
      const input = byId('rename-input');
      const name = input instanceof HTMLInputElement ? input.value : '';
      void fetch(`${ORG}/chat_conversations/${current}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      }).then(
        () => api.renames.push('saved'),
        () => api.renames.push('failed'),
      );
      return;
    }
    if (target?.closest('[data-testid="chat-input-send"]')) {
      event.preventDefault();
      send();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    if (!(event.target instanceof Element)) return;
    if (!event.target.closest(editorSel)) return;
    event.preventDefault();
    const button = sendButton();
    if (!button.disabled) button.click();
  });
  document.addEventListener('submit', (event) => {
    event.preventDefault();
  });
  addEventListener('popstate', show);
  addEventListener('pageshow', (event) => {
    api.pageshows.push(event.persisted);
  });
  setInterval(() => void sync(), 1000);
  clearEditor();
  show();
}

/** The script the copy serves: `claudePageMain` as written, run at once. */
export function claudePageScript(): string {
  return `(${claudePageMain.toString()})();`;
}
