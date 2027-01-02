/**
 * The page script of the local chatgpt.com copy. `pageMain` runs in the
 * browser: the harness serves its source (`pageScript()`), so it must not
 * use anything from this module's scope.
 *
 * It behaves like ChatGPT where the extension depends on it: a composer that
 * sends with fetch, a sidebar with client-side navigation, conversations
 * stored on the server, a conversation ID shown in the URL 0.8 s after the
 * first send, replies polled from the server, and an editable writing card
 * (the sanitised ChatGPT fixture) in replies to "Draft an email to …". Each
 * card edit is saved like ChatGPT saves it: POST …/conversation/<id>/
 * writing-blocks with the card text as markdown, "@" and "_" backslash-
 * escaped and spaces between digits written as &#x20;.
 */

/** Outcome of a request made through the page's own network functions. */
export type RequestOutcome = 'sent' | 'blocked';

export interface PageRequest {
  readonly transport: 'fetch' | 'xhr' | 'beacon';
  readonly method: string;
  readonly url: string;
  readonly body: string | null;
}

/** What the harness reads and calls on `window.__pv`. */
export interface PageApi {
  /** Card saves: 'saved' or 'failed', in order. */
  readonly cardSaves: string[];
  /** Chat renames: 'saved' or 'failed', in order. */
  readonly renames: string[];
  /** Placeholder URLs (/c/local-…) the page showed, in order. */
  readonly localUrls: string[];
  /** `pageshow` events: whether the page came from the back/forward cache. */
  readonly pageshows: boolean[];
  /** Message requests the page could not send (blocked or failed). */
  failedSends: number;
  request(request: PageRequest): Promise<RequestOutcome>;
  /**
   * Copies with chat titles (ChatGPT, claude.ai): renames chat `id` as the
   * site does; 'saved' or 'failed'.
   */
  rename?: (id: string, title: string) => Promise<'saved' | 'failed'>;
  /** Sends a rename of chat `id` with exactly this body text. */
  renameRaw?: (id: string, body: string) => Promise<'saved' | 'failed'>;
  /** Renders the sidebar rows and header again from the site's data. */
  rerenderTitles?: () => void;
  /**
   * How the rename control writes its body: 'site' as the site does,
   * 'unpinned' with an extra field (a shape the net does not rewrite).
   */
  renameShape?: 'site' | 'unpinned';
}

interface StoredMessage {
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly card?: { readonly recipient: string; readonly text: string };
}

export function pageMain(): void {
  const editorSel = 'form[data-chatgpt-composer] [contenteditable="true"]';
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
  /**
   * A card is saved this long after the last keystroke (ChatGPT's own delay
   * is not known; the extension's warning comes 300 ms after typing stops).
   */
  const CARD_SAVE_DELAY_MS = 1000;
  const BS = String.fromCharCode(92);
  let current: string | null = null;
  let rendered = 0;
  let syncing = false;

  /** A rename as ChatGPT sends it, with exactly this body text. */
  const renameWith = (id: string, body: string): Promise<'saved' | 'failed'> =>
    fetch(`/backend-api/conversation/id/${id}/rename`, {
      method: 'POST',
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
    rename: (id, title) => renameWith(id, JSON.stringify({ title })),
    renameRaw: renameWith,
    rerenderTitles: () => {
      renderRows();
    },
    request: (request) => {
      if (request.transport === 'beacon') {
        return Promise.resolve(
          navigator.sendBeacon(request.url, request.body) ? 'sent' : 'blocked',
        );
      }
      if (request.transport === 'xhr') {
        return new Promise((resolve) => {
          const xhr = new XMLHttpRequest();
          xhr.open(request.method, request.url);
          xhr.addEventListener('load', () => {
            resolve('sent');
          });
          xhr.addEventListener('error', () => {
            resolve('blocked');
          });
          xhr.send(request.body);
        });
      }
      return fetch(request.url, {
        method: request.method,
        ...(request.body === null
          ? {}
          : {
              body: request.body,
              headers: { 'content-type': 'application/json' },
            }),
      }).then(
        () => 'sent' as const,
        () => 'blocked' as const,
      );
    },
  };
  Reflect.set(window, '__pv', api);

  /** The server's conversation ID in the URL; a local placeholder is none. */
  const idFromPath = (): string | null => {
    const id = /^\/c\/([A-Za-z0-9-]+)$/.exec(location.pathname)?.[1] ?? null;
    return id === null || id.startsWith('local-') ? null : id;
  };

  /** The card text as ChatGPT's markdown serialiser writes it. */
  const markdown = (text: string): string => {
    let out = '';
    for (let i = 0; i < text.length; i += 1) {
      const c = text.charAt(i);
      const digitsAround =
        /\d/.test(text.charAt(i - 1)) && /\d/.test(text.charAt(i + 1));
      if (c === '@' || c === '_') out += BS + c;
      else if (c === ' ' && digitsAround) out += '&#x20;';
      else out += c;
    }
    return out;
  };

  const saveCard = (editor: HTMLElement, recipient: string): void => {
    if (current === null) return;
    const body = JSON.stringify({
      conversation_id: current,
      message_id: editor.dataset.messageId,
      updated_at: new Date().toISOString(),
      writing_block: {
        content: markdown(editor.textContent),
        metadata: { subject: 'Re: plan', recipient, suggested_followups: [] },
        variant: 'email',
      },
    });
    fetch(`/backend-api/conversation/${current}/writing-blocks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    }).then(
      () => api.cardSaves.push('saved'),
      () => api.cardSaves.push('failed'),
    );
  };

  const renderCard = (
    container: Element,
    card: NonNullable<StoredMessage['card']>,
    index: number,
  ): void => {
    const node = template('tpl-card').content.cloneNode(true);
    if (!(node instanceof DocumentFragment)) return;
    const editor = node.querySelector('.ProseMirror');
    if (!(editor instanceof HTMLElement)) throw new Error('card editor');
    editor.dataset.card = '';
    editor.dataset.messageId = `m-${index.toString()}`;
    editor.replaceChildren();
    const paragraph = document.createElement('p');
    paragraph.textContent = card.text;
    editor.append(paragraph);
    // The card's "To" line and Connect email, outside its editor, under
    // the card's header (the owner saw the line apart from the text; its
    // exact place on ChatGPT has no capture yet).
    const to = document.createElement('div');
    to.dataset.cardTo = '';
    to.textContent = `To: ${card.recipient}`;
    const header = node.querySelector('header');
    if (header === null) throw new Error('card header');
    header.after(to);
    const connect = document.createElement('button');
    connect.type = 'button';
    connect.textContent = 'Connect email';
    header.parentElement?.append(connect);
    let timer: ReturnType<typeof setTimeout> | undefined;
    editor.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        saveCard(editor, card.recipient);
      }, CARD_SAVE_DELAY_MS);
    });
    container.append(node);
  };

  const render = (message: StoredMessage, index: number): void => {
    const tpl = template(message.role === 'user' ? 'tpl-user' : 'tpl-reply');
    const node = tpl.content.cloneNode(true);
    if (!(node instanceof DocumentFragment)) return;
    const slot = node.querySelector('[data-slot]');
    if (slot) slot.textContent = message.text;
    if (message.card) {
      const container =
        node.querySelector('[data-markdown-text-style="assistant-message"]') ??
        node.firstElementChild;
      if (container) renderCard(container, message.card, index);
    }
    thread.append(node);
  };

  const sync = async (): Promise<void> => {
    if (syncing || current === null) return;
    syncing = true;
    try {
      const id = current;
      const response = await fetch(`/api/conv/${id}`);
      const messages = (await response.json()) as StoredMessage[];
      if (id !== current) return;
      for (; rendered < messages.length; rendered += 1) {
        const message = messages[rendered];
        if (message) render(message, rendered);
      }
    } finally {
      syncing = false;
    }
  };

  const list = async (): Promise<void> => {
    const ids = (await (await fetch('/api/list')).json()) as string[];
    convs.replaceChildren();
    for (const id of ids) {
      const a = document.createElement('a');
      a.href = `/c/${id}`;
      a.textContent = id;
      a.dataset.conv = id;
      convs.append(a);
    }
  };

  /**
   * The chat header (owner's snapshot): the title in a menu button, two
   * spans deep. ChatGPT shows none on a new chat.
   */
  const renderHeader = (): void => {
    header.replaceChildren();
    const title = titleData.find((entry) => entry.id === current)?.title;
    if (title === undefined) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('data-chat-title-menu', 'true');
    const outer = document.createElement('span');
    outer.className = 'min-w-0 truncate';
    const inner = document.createElement('span');
    inner.className = 'block truncate';
    inner.textContent = title;
    outer.append(inner);
    button.append(outer);
    header.append(button);
  };

  /**
   * Sidebar rows (owner's snapshot): a row group and its link carry the
   * title as aria-label, the title span is nested three deep, and the
   * active row has aria-current="page". Rendered afresh each time, as a
   * React list re-renders.
   */
  const renderRows = (): void => {
    rows.replaceChildren();
    for (const { id, title } of titleData) {
      const item = document.createElement('div');
      item.setAttribute('role', 'listitem');
      const group = document.createElement('div');
      group.setAttribute('data-sidebar-archive-chatgpt-id', id);
      group.setAttribute('aria-label', title);
      group.setAttribute('role', 'group');
      const link = document.createElement('a');
      link.setAttribute('data-interactive-row-link', 'true');
      link.setAttribute('aria-label', title);
      link.href = `/c/${id}`;
      if (id === current) {
        group.setAttribute('aria-current', 'page');
        link.setAttribute('aria-current', 'page');
      }
      const titleSpan = document.createElement('span');
      titleSpan.setAttribute('data-thread-title', 'true');
      const marquee = document.createElement('span');
      marquee.setAttribute('data-marquee-content', 'true');
      const text = document.createElement('span');
      text.setAttribute('dir', 'auto');
      text.textContent = title;
      marquee.append(text);
      titleSpan.append(marquee);
      link.append(titleSpan);
      group.append(link);
      item.append(group);
      rows.append(item);
    }
    renderHeader();
  };

  /** Loads the rows after a "Loading chats" placeholder, as ChatGPT does. */
  const loadTitles = async (): Promise<void> => {
    const loading = document.createElement('div');
    loading.setAttribute('role', 'status');
    const label = document.createElement('span');
    label.className = 'sr-only';
    label.textContent = 'Loading chats';
    loading.append(label);
    rows.replaceChildren(loading);
    await new Promise((resolve) => setTimeout(resolve, 300));
    titleData = (await (await fetch('/api/titles')).json()) as {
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

  /**
   * ChatGPT's in-app "New chat": a fresh composer is mounted while the
   * previous one stays in the page (hidden) before it, and the first send
   * shows /c/local-chatgpt%3A<uuid> at once, before the server's ID.
   */
  let localIds = false;
  const appNewChat = (): void => {
    const forms = document.querySelectorAll('form[data-chatgpt-composer]');
    const shown = Array.from(forms).find(
      (form) => !form.hasAttribute('hidden'),
    );
    if (shown) {
      const fresh = shown.cloneNode(true);
      if (fresh instanceof HTMLFormElement) {
        const editor = fresh.querySelector('[contenteditable="true"]');
        if (editor) editor.textContent = '';
        shown.setAttribute('hidden', '');
        shown.after(fresh);
      }
    }
    localIds = true;
    history.pushState({}, '', '/');
    show();
  };

  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('#new-chat-app')) {
      event.preventDefault();
      appNewChat();
      return;
    }
    const link = target?.closest('a[href]');
    if (link) {
      event.preventDefault();
      history.pushState({}, '', link.getAttribute('href'));
      show();
      return;
    }
    // Renaming the chat: POST …/conversation/id/<id>/rename {title}, as
    // ChatGPT does (owner's live net.write line, P8.4).
    if (target?.closest('#rename-save') && current !== null) {
      const input = byId('rename-input');
      const title = input instanceof HTMLInputElement ? input.value : '';
      const body =
        api.renameShape === 'unpinned'
          ? JSON.stringify({ title, source: 'sidebar' })
          : JSON.stringify({ title });
      void renameWith(current, body).then((outcome) => {
        api.renames.push(outcome);
      });
      return;
    }
    const button = target?.closest(
      'form[data-chatgpt-composer] button[type="submit"]',
    );
    if (!button) return;
    event.preventDefault();
    // The composer the button belongs to (there may be more than one).
    const editor = button
      .closest('form')
      ?.querySelector('[contenteditable="true"]');
    const text = editor?.textContent ?? '';
    if (!editor || !text.trim()) return;
    editor.textContent = '';
    const startedIn = current;
    if (startedIn === null && localIds) {
      const local = `/c/local-chatgpt%3A${crypto.randomUUID()}`;
      api.localUrls.push(local);
      history.pushState({}, '', local);
    }
    fetch('/backend-api/f/conversation', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'next',
        conversation_id: startedIn,
        messages: [
          {
            author: { role: 'user' },
            content: { content_type: 'text', parts: [text] },
          },
        ],
      }),
    })
      .then((r) => r.json() as Promise<{ conversation_id: string }>)
      .then(
        (reply) => {
          if (startedIn === null && current === null && idFromPath() === null) {
            setTimeout(() => {
              history.pushState({}, '', `/c/${reply.conversation_id}`);
              current = reply.conversation_id;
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
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    if (!(event.target instanceof Element)) return;
    const editor = event.target.closest(editorSel);
    if (!editor) return;
    event.preventDefault();
    const send = editor.closest('form')?.querySelector('button[type="submit"]');
    if (send instanceof HTMLElement) send.click();
  });
  document.addEventListener('submit', (event) => {
    event.preventDefault();
  });
  addEventListener('popstate', show);
  addEventListener('pageshow', (event) => {
    api.pageshows.push(event.persisted);
  });
  setInterval(() => void sync(), 1000);
  // File uploads as ChatGPT makes them (live capture, 2 Jan 2027): the
  // file's details, its bytes by XHR to a signed storage URL, then the
  // processing request. The line shown says how it went.
  const uploadLine = (text: string): void => {
    const line = document.createElement('div');
    line.textContent = text;
    document.getElementById('uploads')?.append(line);
  };
  const putFile = (url: string, file: File): Promise<void> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', url);
      xhr.addEventListener('load', () => {
        if (xhr.status < 300) resolve();
        else reject(new Error(`status ${xhr.status.toString()}`));
      });
      xhr.addEventListener('error', () => {
        reject(new Error('network'));
      });
      xhr.send(file);
    });
  const uploadFile = async (file: File): Promise<void> => {
    const meta = await fetch('/backend-api/files', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        file_name: file.name,
        file_size: file.size,
        use_case: 'my_files',
      }),
    });
    const { file_id: id, upload_url: url } = (await meta.json()) as {
      file_id: string;
      upload_url: string;
    };
    await putFile(url, file);
    await fetch('/backend-api/files/process_upload_stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file_id: id, file_name: file.name }),
    });
  };
  document.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.id !== 'upload') return;
    for (const file of target.files ?? []) {
      uploadFile(file).then(
        () => {
          uploadLine('Uploaded');
        },
        () => {
          uploadLine('Upload failed because of a network issue');
        },
      );
    }
  });
  const initialEditor = document.querySelector(editorSel);
  if (initialEditor) initialEditor.textContent = '';
  show();
}

/** The script the copy serves: `pageMain` as written, run at once. */
export function pageScript(): string {
  return `(${pageMain.toString()})();`;
}
