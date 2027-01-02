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
  readonly memory?: string;
  readonly draft?: { readonly subject: string; readonly body: string };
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
  const rows = byId('rows');
  const header = byId('header');
  let titleData: { id: string; title: string }[] = [];
  const docText = byId('doc-text');
  const DOC_SAVE_DELAY_MS = 1000;
  let current: string | null = null;
  let rendered = 0;
  let syncing = false;

  /** A rename as claude.ai sends it, with exactly this body text. */
  const renameWith = (id: string, body: string): Promise<'saved' | 'failed'> =>
    fetch(`${ORG}/chat_conversations/${id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body,
    }).then(
      () => {
        void loadTitles();
        return 'saved' as const;
      },
      () => 'failed' as const,
    );

  const api: PageApi = {
    cardSaves: [],
    renames: [],
    localUrls: [],
    pageshows: [],
    failedSends: 0,
    rename: (id, title) => renameWith(id, JSON.stringify({ name: title })),
    renameRaw: (id, body) => renameWith(id, body),
    rerenderTitles: () => {
      renderRows();
    },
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
    if (message.memory !== undefined && reply) {
      reply.prepend(memoryLine(message.memory));
    }
    if (message.draft !== undefined && reply) {
      const heading = reply.querySelector('h3');
      if (heading === null) reply.prepend(draftCard(message.draft));
      else heading.after(draftCard(message.draft));
    }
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

  /**
   * An email draft as claude.ai shows it (owner's capture, 31 Dec 2026): a
   * Tabs block whose subject and body are textareas marked
   * data-copy-as-text, a Copy button, and a split button whose first
   * button is "Send via Gmail" (it opens Gmail; here it only counts).
   */
  const draftCard = (draft: { subject: string; body: string }): HTMLElement => {
    const el = (tag: string, attrs: Record<string, string> = {}) => {
      const node = document.createElement(tag);
      for (const [name, value] of Object.entries(attrs)) {
        node.setAttribute(name, value);
      }
      return node;
    };
    const card = el('div', { class: 'relative isolate min-w-0 font-sans' });
    const tabs = el('div', { 'data-cds': 'Tabs' });
    const grid = el('div', { class: 'grid' });
    const row = el('div', { class: 'cds-text-entry-floored grid' });
    const label = el('label');
    const caption = el('span', { class: 'text-caption' });
    caption.textContent = 'Subject:';
    label.append(caption);
    const subject = el('textarea', { 'data-copy-as-text': 'inline' });
    if (subject instanceof HTMLTextAreaElement) subject.value = draft.subject;
    row.append(label, subject);
    const panel = el('div', { role: 'tabpanel', class: 'cds-tab-panel' });
    const body = el('textarea', { 'data-copy-as-text': 'true' });
    if (body instanceof HTMLTextAreaElement) body.value = draft.body;
    panel.append(body);
    grid.append(row, panel);
    tabs.append(grid);
    const actions = el('div', { class: 'flex flex-wrap items-center gap-xs' });
    const copy = el('button', { type: 'button', 'data-cds': 'Button' });
    copy.textContent = 'Copy';
    const split = el('div', {
      role: 'group',
      'data-cds': 'SplitDropdownButton',
    });
    const send = el('button', { type: 'button', 'data-cds': 'Button' });
    send.textContent = 'Send via Gmail';
    send.addEventListener('click', () => {
      document.body.dataset.gmailClicks = String(
        Number(document.body.dataset.gmailClicks ?? '0') + 1,
      );
    });
    const more = el('button', { type: 'button', 'aria-label': 'More options' });
    split.append(send, more);
    actions.append(copy, split);
    card.append(tabs, actions);
    return card;
  };

  /**
   * The memory line of a reply (owner's snapshot, TurnStatus): "Updated
   * memory" and the file name in sibling inline spans, the file's path as
   * the name span's title and the toggle's aria-description.
   */
  const memoryLine = (file: string): HTMLElement => {
    const path = `/people/${file}`;
    const status = document.createElement('div');
    status.setAttribute('data-testid', 'TurnStatus');
    status.setAttribute('data-cds', 'TurnStatus');
    status.setAttribute('data-state', 'done');
    const row = document.createElement('div');
    row.setAttribute('role', 'group');
    row.setAttribute('data-cds-row', '');
    const text = document.createElement('span');
    text.id = 'memory-text';
    const label = document.createElement('span');
    label.id = 'memory-label';
    const morph = document.createElement('span');
    morph.setAttribute('data-morph-key', 'done|Updated memory');
    const word = document.createElement('span');
    word.setAttribute('dir', 'auto');
    word.textContent = 'Updated memory';
    morph.append(word);
    label.append(morph);
    const meta = document.createElement('span');
    meta.id = 'memory-meta';
    meta.setAttribute('data-cds-row-subject', '');
    meta.setAttribute('dir', 'auto');
    meta.title = path;
    meta.textContent = file;
    text.append(label, meta);
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.setAttribute('aria-labelledby', 'memory-label memory-meta');
    toggle.setAttribute('aria-description', path);
    row.append(text, toggle);
    status.append(row);
    return status;
  };

  /**
   * The chat header (owner's snapshot): the title button (its text and
   * "…, rename chat") and the title menu button (data-tip and aria-label
   * "More options for …").
   */
  const renderHeader = (): void => {
    header.replaceChildren();
    const title = titleData.find((entry) => entry.id === current)?.title;
    if (title === undefined) return;
    const bar = document.createElement('header');
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('data-testid', 'chat-header');
    const heading = document.createElement('h2');
    const name = document.createElement('button');
    name.type = 'button';
    name.setAttribute('data-tip', 'Rename');
    name.setAttribute('aria-label', `${title}, rename chat`);
    name.setAttribute('data-action', 'name');
    const span = document.createElement('span');
    span.setAttribute('dir', 'auto');
    span.textContent = title;
    name.append(span);
    heading.append(name);
    const menu = document.createElement('button');
    menu.type = 'button';
    menu.setAttribute('data-tip', `More options for ${title}`);
    menu.setAttribute('aria-label', `More options for ${title}`);
    menu.setAttribute('data-testid', 'chat-title-menu');
    menu.setAttribute('data-action', 'title');
    bar.append(heading, menu);
    header.append(bar);
  };

  /**
   * Sidebar rows (owner's snapshot): the row carries the title as data-tip,
   * the link's span holds it, the menu button says "More options for …".
   * Rendered afresh each time, as a React list re-renders.
   */
  const renderRows = (): void => {
    rows.replaceChildren();
    for (const { id, title } of titleData) {
      const row = document.createElement('li');
      row.setAttribute('data-row-key', `chat:${id}`);
      row.setAttribute('data-row', '');
      row.setAttribute('data-tip', title);
      row.setAttribute('data-tip-side', 'right');
      const link = document.createElement('a');
      link.href = `/chat/${id}`;
      link.setAttribute('data-row-main-button', 'true');
      const span = document.createElement('span');
      span.setAttribute('dir', 'auto');
      span.setAttribute('data-name-cut', '');
      span.textContent = title;
      link.append(span);
      const more = document.createElement('button');
      more.type = 'button';
      more.setAttribute('aria-label', `More options for ${title}`);
      more.setAttribute('data-action', 'row');
      row.append(link, more);
      rows.append(row);
    }
    renderHeader();
  };

  /** Loads the rows after a loading placeholder, as the sidebar does. */
  const loadTitles = async (): Promise<void> => {
    const loading = document.createElement('li');
    loading.setAttribute('role', 'status');
    loading.textContent = 'Loading chats';
    rows.replaceChildren(loading);
    await new Promise((resolve) => setTimeout(resolve, 300));
    titleData = (await (await fetch('/api/e2e/titles')).json()) as {
      id: string;
      title: string;
    }[];
    renderRows();
  };

  const show = (): void => {
    current = idFromPath();
    rendered = 0;
    thread.replaceChildren();
    void sync();
    void list();
    void loadTitles();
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
              void loadTitles();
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
      const body =
        api.renameShape === 'unpinned'
          ? JSON.stringify({ name, source: 'sidebar' })
          : JSON.stringify({ name });
      void renameWith(current, body).then((outcome) => {
        api.renames.push(outcome);
      });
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
  // File uploads (provisional shape until claude.ai's is captured live):
  // the file as form data in one first-party request.
  document.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.id !== 'upload') return;
    for (const file of target.files ?? []) {
      const form = new FormData();
      form.append('file', file);
      const line = (text: string): void => {
        const item = document.createElement('div');
        item.textContent = text;
        document.getElementById('uploads')?.append(item);
      };
      fetch(`${ORG}/upload`, { method: 'POST', body: form }).then(
        (response) => {
          line(response.ok ? 'Uploaded' : 'Upload failed');
        },
        () => {
          line('Upload failed');
        },
      );
    }
  });
  setInterval(() => void sync(), 1000);
  clearEditor();
  show();
}

/** The script the copy serves: `claudePageMain` as written, run at once. */
export function claudePageScript(): string {
  return `(${claudePageMain.toString()})();`;
}
