/**
 * The page script of the local gemini.google.com copy. `geminiPageMain`
 * runs in the browser: the harness serves its source (`geminiPageScript()`),
 * so it must not use anything from this module's scope.
 *
 * It behaves like Gemini where the extension depends on it (snapshots of
 * 6 Dec 2026, the owner's capture of 26 Dec 2026): a Quill composer
 * (paragraphs in .ql-editor) whose Send button turns into Stop while a
 * reply is written; sends, edits and regenerations go by XHR POST to
 * geminiweb-pa.clients6.google.com/v1/executeGraphqlStream as a WebChannel
 * form (count, ofs, req<N>___data__) whose data is JSON {start: {…,
 * variablesJson}} and variablesJson a JSON string with
 * input.request.query.text (the prompt), botguard fields, IDs and
 * settings; the channel's first POST carries the page's Authorization
 * header in a form field and no message. A new chat at /app moves to
 * /app/<16 hex> 0.8 s after the first reply; replies carry aria-busy while
 * written; an Edit button turns a prompt into a Quill edit box with Cancel
 * and Update (Enter saves); a Regenerate button on replies; batchexecute
 * POSTs during sends (no typed text); the Recent chats sidebar
 * (side-navigation-v2, rows with a title bdi and a "More options for …"
 * menu button) loaded by GET executeQuery; a rename by fetch POST
 * executeQuery {querySignature, variables: {conversationId, title}}; and
 * a Canvas panel (an editor) showing the last prompt as the site received
 * it.
 */
import type { PageApi } from './page.ts';

interface StoredMessage {
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

/** What the Gemini checks call on `window.__gemini`. */
export interface GeminiPageApi {
  /**
   * Sends a send request made up by the page (another message first, so
   * its prompt is req1): 'sent' or 'blocked'.
   */
  streamSend(prompt: string): Promise<'sent' | 'blocked'>;
  /** Other traffic on the path: the Authorization POST or a non-send. */
  traffic(kind: 'auth' | 'other'): Promise<'sent' | 'blocked'>;
  /** A batchexecute POST whose f.req carries `text`. */
  batch(text: string): Promise<'sent' | 'blocked'>;
  /** A play.google.com/log POST whose body carries `text`. */
  log(text: string): Promise<'sent' | 'blocked'>;
}

export function geminiPageMain(): void {
  const API =
    'https://geminiweb-pa.clients6.google.com/v1/executeGraphqlStream';
  const QUERY = '/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery';
  const editorSel = 'input-area-v2 rich-textarea .ql-editor';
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
  const recent = byId('recent');
  const canvas = byId('canvas-editor');
  let current: string | null = null;
  /** The conversation as the site stored it. */
  let stored: StoredMessage[] = [];
  let rendered = 0;
  let syncing = false;
  let streaming = false;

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

  /** A made-up token of `length` from a label (fixed, not secret). */
  const token = (label: string, length: number): string => {
    let out = '';
    let seed = 20261226;
    for (const char of label)
      seed = Math.imul(seed ^ char.charCodeAt(0), 0x85ebca6b);
    while (out.length < length) {
      seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) >>> 0;
      out += seed.toString(16).padStart(8, '0');
    }
    return out.slice(0, length);
  };

  /** Messages sent on the channel so far (WebChannel's `ofs`). */
  let offset = 0;

  /**
   * A WebChannel form: count, ofs (messages sent before on the channel),
   * then req<N>___data__ numbered within the request (capture: ofs=1 with
   * req0___data__).
   */
  const channelForm = (messages: readonly string[]): string => {
    const form = new URLSearchParams({
      count: messages.length.toString(),
      ofs: offset.toString(),
    });
    messages.forEach((message, index) => {
      form.set(`req${index.toString()}___data__`, message);
    });
    offset += messages.length;
    return form.toString();
  };

  /** A send's message: {start: {…, variablesJson}} with the prompt inside. */
  const sendMessage = (prompt: string): string =>
    JSON.stringify({
      start: {
        subscriptionId: `S${offset.toString()}`,
        persistedQueryId: token('persisted', 46),
        operationName: token('operation', 44),
        variablesJson: JSON.stringify({
          input: {
            request: {
              query: { text: prompt, isZeroStatePrompt: false },
              clientTurnId: token(`turn${offset.toString()}`, 83),
              botguardResponse: token('botguard', 120),
              botguardSalt: token('salt', 32),
              identifiers:
                current === null ? {} : { conversationId: `c_${current}` },
              clientCapabilities: ['CANVAS', 'IMAGE_GENERATION'],
              deviceContext: { platform: 'WEB', screenClass: 'LARGE' },
              interfaceLocale: 'en-GB',
              memoryOptions: { enabled: true },
              requestedModeId: 'default',
              requestedModeCategory: 'STANDARD',
              requestedThinkingLevel: 'AUTO',
              smartModelSelectionEnabled: true,
              uiProperties: { theme: 'light', experiment: 'Grounding Arm' },
              disableQuiz: false,
            },
          },
        }),
      },
    });

  /** A message on the path that is not a send. */
  const otherMessage = (): string =>
    JSON.stringify({
      start: {
        subscriptionId: `S${offset.toString()}`,
        persistedQueryId: token('other', 46),
        operationName: token('other-op', 44),
        variablesJson: JSON.stringify({
          input: { conversationId: current === null ? '' : `c_${current}` },
        }),
      },
    });

  /** Posts a form on the channel by XHR; resolves with the response. */
  const post = (body: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', API);
      xhr.setRequestHeader(
        'content-type',
        'application/x-www-form-urlencoded;charset=UTF-8',
      );
      xhr.onload = () => {
        resolve(xhr.responseText);
      };
      xhr.onerror = () => {
        reject(new Error('executeGraphqlStream failed'));
      };
      xhr.send(body);
    });

  /** The channel's first POST: the Authorization header, no message. */
  const authorize = (): Promise<string> => {
    const body = new URLSearchParams({
      count: '1',
      ofs: offset.toString(),
      headers: `Authorization: SAPISIDHASH 1766750000_${token('sapisid', 40)} SAPISID1PHASH 1766750000_${token('sapisid1p', 40)}`,
      req0___data__: JSON.stringify({
        subscribe: { subscriptionId: 'S0' },
      }),
    }).toString();
    offset += 1;
    return post(body);
  };
  const channel = authorize();

  /** A batchexecute RPC, as Gemini fires during a send. */
  const batch = (text: string): Promise<'sent' | 'blocked'> =>
    fetch('/_/BardChatUi/data/batchexecute?rpcids=ESY5D&source-path=/app', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body: `f.req=${encodeURIComponent(JSON.stringify([['ESY5D', JSON.stringify([text, [5]]), null, 'generic']]))}&`,
    }).then(
      () => 'sent' as const,
      () => 'blocked' as const,
    );

  /** Sends a prompt; resolves with the conversation's ID. */
  const streamSend = async (prompt: string, lead = false): Promise<string> => {
    await channel.catch(() => undefined);
    void batch('');
    const messages = lead
      ? [otherMessage(), sendMessage(prompt)]
      : [sendMessage(prompt)];
    const answer = JSON.parse(await post(channelForm(messages))) as {
      conversation: string;
    };
    return answer.conversation;
  };

  const outcome = (work: Promise<unknown>): Promise<'sent' | 'blocked'> =>
    work.then(
      () => 'sent' as const,
      () => 'blocked' as const,
    );
  const gemini: GeminiPageApi = {
    streamSend: (prompt) => outcome(streamSend(prompt, true)),
    traffic: (kind) =>
      outcome(
        kind === 'auth' ? authorize() : post(channelForm([otherMessage()])),
      ),
    batch,
    log: (text) =>
      outcome(
        fetch('https://play.google.com/log?format=json&authuser=0', {
          method: 'POST',
          mode: 'no-cors',
          body: JSON.stringify([[1, null, null, [text]]]),
        }),
      ),
  };
  Reflect.set(window, '__gemini', gemini);

  const idFromPath = (): string | null =>
    /^\/app\/([0-9a-f]{16})$/.exec(location.pathname)?.[1] ?? null;

  const editor = (): HTMLElement => {
    const el = document.querySelector(editorSel);
    if (!(el instanceof HTMLElement)) throw new Error('editor');
    return el;
  };
  const sendHost = (): HTMLElement => {
    const el = document.querySelector('.send-button');
    if (!(el instanceof HTMLElement)) throw new Error('send button');
    return el;
  };
  /** Send, or Stop while a reply is written (class and icon change). */
  const showStop = (stop: boolean): void => {
    streaming = stop;
    const host = sendHost();
    host.classList.toggle('stop', stop);
    host.classList.toggle('submit', !stop);
    host
      .querySelector('mat-icon')
      ?.setAttribute('data-mat-icon-name', stop ? 'stop' : 'arrow_upward');
  };
  const paragraphs = (el: HTMLElement): string =>
    Array.from(el.querySelectorAll('p'), (p) => p.textContent).join('\n');
  const clearEditor = (): void => {
    const p = document.createElement('p');
    p.append(document.createElement('br'));
    editor().replaceChildren(p);
  };

  const startEdit = (container: Element, index: number): void => {
    const fragment = template('tpl-edit').content.cloneNode(true);
    if (!(fragment instanceof DocumentFragment)) return;
    const node = fragment.querySelector('.user-query-container');
    const box = node?.querySelector('.ql-editor');
    const update = node?.querySelector('.update-button button');
    const cancel = node?.querySelector('.cancel-button button');
    if (!node || !(box instanceof HTMLElement) || !update) return;
    const p = document.createElement('p');
    p.textContent = stored[index]?.text ?? '';
    box.replaceChildren(p);
    const submit = (): void => {
      const prompt = paragraphs(box);
      if (!prompt.trim()) return;
      void streamSend(prompt).then(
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
    update.addEventListener('click', submit);
    box.addEventListener('keydown', (event) => {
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
    container.replaceWith(node);
  };

  const render = (message: StoredMessage, index: number): void => {
    const tpl = template(message.role === 'user' ? 'tpl-user' : 'tpl-reply');
    const node = tpl.content.cloneNode(true);
    if (!(node instanceof DocumentFragment)) return;
    if (message.role === 'user') {
      for (const slot of node.querySelectorAll('[data-slot]')) {
        slot.textContent = message.text;
      }
      const container = node.querySelector('.user-query-container');
      node
        .querySelector('[data-test-id="prompt-edit-button"] button')
        ?.addEventListener('click', () => {
          if (container) startEdit(container, index);
        });
      thread.append(node);
      return;
    }
    const slot = node.querySelector('[data-slot]');
    const markdown = node.querySelector('.markdown');
    markdown?.setAttribute('aria-busy', 'true');
    node
      .querySelector('[data-e2e="regenerate"]')
      ?.addEventListener('click', () => {
        const prompt = stored[index - 1]?.text ?? '';
        void streamSend(prompt).then(
          () => void sync(),
          () => {
            api.failedSends += 1;
          },
        );
      });
    thread.append(node);
    showStop(true);
    // Written while "streaming", then marked finished.
    setTimeout(() => {
      if (slot) slot.textContent = message.text;
      setTimeout(() => {
        markdown?.setAttribute('aria-busy', 'false');
        showStop(false);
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
      stored = messages;
      for (; rendered < messages.length; rendered += 1) {
        const message = messages[rendered];
        if (message) render(message, rendered);
      }
      const lastUser = [...messages].reverse().find((m) => m.role === 'user');
      if (lastUser) {
        const p = document.createElement('p');
        p.textContent = lastUser.text;
        canvas.replaceChildren(p);
      }
    } finally {
      syncing = false;
    }
  };

  let titleData: { id: string; title: string }[] = [];

  /**
   * The Recent chats rows (owner's snapshot): a link with the chat's ID
   * and its title in a bdi, and a menu button labelled "More options for
   * …". Rendered afresh each time, as the site's list re-renders.
   */
  const renderRows = (): void => {
    recent.replaceChildren();
    for (const { id, title } of titleData) {
      const row = document.createElement('div');
      row.setAttribute('data-test-id', 'conversation');
      const link = document.createElement('a');
      link.setAttribute('data-conversation-id', `c_${id}`);
      link.href = `/app/${id}`;
      if (id === current) {
        link.setAttribute('aria-current', 'page');
        link.setAttribute('data-status', 'active');
      }
      const outer = document.createElement('span');
      const box = document.createElement('div');
      const name = document.createElement('span');
      name.setAttribute('data-test-id', 'conversation-title');
      name.setAttribute('dir', 'ltr');
      const bdi = document.createElement('bdi');
      bdi.setAttribute('dir', 'ltr');
      bdi.textContent = title;
      name.append(bdi);
      box.append(name);
      outer.append(box);
      link.append(outer);
      const holder = document.createElement('div');
      const inner = document.createElement('div');
      const menu = document.createElement('button');
      menu.type = 'button';
      menu.setAttribute('aria-expanded', 'false');
      menu.setAttribute('aria-haspopup', 'menu');
      menu.setAttribute('data-test-id', 'actions-menu-button');
      menu.setAttribute('aria-label', `More options for ${title}`);
      inner.append(menu);
      holder.append(inner);
      row.append(link, holder);
      recent.append(row);
    }
  };

  /** Loads the rows by GET executeQuery (a read), as the sidebar does. */
  const list = async (): Promise<void> => {
    const variables = encodeURIComponent(JSON.stringify({ pageSize: 20 }));
    const response = await fetch(`${QUERY}?variables=${variables}`);
    titleData = (await response.json()) as { id: string; title: string }[];
    renderRows();
  };

  /** Renames chat `id` by POST executeQuery with exactly `body`. */
  const renameWith = (body: string): Promise<'saved' | 'failed'> =>
    fetch(QUERY, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    }).then(
      async () => {
        await list();
        return 'saved' as const;
      },
      () => 'failed' as const,
    );
  const renameBody = (id: string, title: string): string =>
    api.renameShape === 'unpinned'
      ? JSON.stringify({
          querySignature: token('rename', 46),
          variables: { conversationId: `c_${id}`, title, source: 'sidebar' },
        })
      : JSON.stringify({
          querySignature: token('rename', 46),
          variables: { conversationId: `c_${id}`, title },
        });
  api.rename = (id, title) => renameWith(renameBody(id, title));
  api.renameRaw = (_id, body) => renameWith(body);
  api.rerenderTitles = renderRows;

  const show = (): void => {
    current = idFromPath();
    stored = [];
    rendered = 0;
    thread.replaceChildren();
    void sync();
    void list();
  };

  const send = (): void => {
    if (streaming) return;
    const prompt = paragraphs(editor());
    if (!prompt.trim()) return;
    clearEditor();
    const startedIn = current;
    void streamSend(prompt).then(
      (id) => {
        if (startedIn === null && current === null) {
          setTimeout(() => {
            history.pushState({}, '', `/app/${id}`);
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
      const title = input instanceof HTMLInputElement ? input.value : '';
      void renameWith(renameBody(current, title)).then((result) => {
        api.renames.push(result);
      });
      return;
    }
    if (target?.closest('.send-button.submit button')) {
      event.preventDefault();
      send();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    if (!(event.target instanceof Element)) return;
    if (!event.target.closest(editorSel)) return;
    event.preventDefault();
    send();
  });
  addEventListener('popstate', show);
  addEventListener('pageshow', (event) => {
    api.pageshows.push(event.persisted);
  });
  setInterval(() => void sync(), 1000);
  clearEditor();
  showStop(false);
  show();
}

/** The script the copy serves: `geminiPageMain` as written, run at once. */
export function geminiPageScript(): string {
  return `(${geminiPageMain.toString()})();`;
}
