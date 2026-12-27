/**
 * The page script of the local gemini.google.com copy. `geminiPageMain`
 * runs in the browser: the harness serves its source (`geminiPageScript()`),
 * so it must not use anything from this module's scope.
 *
 * It behaves like Gemini where the extension depends on it (the owner's
 * capture of 26 Dec 2026, the redesigned page of 27 Dec 2026): a Lexical
 * composer (paragraphs in [data-test-id="prompt-input"]) in a form whose
 * Send button is replaced by a Stop button while a reply is written; sends, edits and regenerations go by XHR POST to
 * geminiweb-pa.clients6.google.com/v1/executeGraphqlStream as a WebChannel
 * form (count, ofs, req<N>___data__) whose data is JSON {start: {…,
 * variablesJson}} and variablesJson a JSON string with
 * input.request.query.text (the prompt), botguard fields, IDs and
 * settings; the channel's first POST carries the page's Authorization
 * header in a form field and no message. A new chat at /app moves to
 * /app/<16 hex> 0.8 s after the first reply; a reply's section says
 * data-turn-status="streaming" while written, then "settled"; an Edit
 * button turns a prompt into an edit form (textarea, Cancel and Update;
 * Enter saves); a Redo button on replies; batchexecute POSTs during sends
 * (no typed text); the chats sidebar (bard-sidenav, rows with a title bdi
 * and a "More options for …" menu button) loaded by GET executeQuery; a rename by fetch POST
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
  /**
   * The channel closing, as live (27 Dec 2026): a beacon to the path with
   * an empty body and the channel's parameters in the query, `header` as
   * its $httpHeaders.
   */
  close(header: string): 'sent' | 'blocked';
  /** A batchexecute POST whose f.req carries `text`. */
  batch(text: string): Promise<'sent' | 'blocked'>;
  /** A play.google.com/log POST whose body carries `text`. */
  log(text: string): Promise<'sent' | 'blocked'>;
  /**
   * Keeps later replies "thinking" (streaming, Stop shown) until
   * `finishReplies`, as a live reply that takes long.
   */
  holdReplies(): void;
  finishReplies(): void;
}

export function geminiPageMain(): void {
  const API =
    'https://geminiweb-pa.clients6.google.com/v1/executeGraphqlStream';
  const QUERY = '/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery';
  const editorSel = 'form [data-test-id="prompt-input"]';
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
  /** Replies kept streaming (holdReplies), finished by finishReplies. */
  let replyHold: (() => void)[] | null = null;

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
    holdReplies: () => {
      replyHold = [];
    },
    finishReplies: () => {
      const waiting = replyHold ?? [];
      replyHold = null;
      for (const finish of waiting) finish();
    },
    streamSend: (prompt) => outcome(streamSend(prompt, true)),
    traffic: (kind) =>
      outcome(
        kind === 'auth' ? authorize() : post(channelForm([otherMessage()])),
      ),
    close: (header) =>
      navigator.sendBeacon(
        `${API}?VER=8&gsessionid=g1&SID=s1&RID=rpc&TYPE=terminate&zx=z1&%24httpHeaders=${encodeURIComponent(header)}`,
        '',
      )
        ? 'sent'
        : 'blocked',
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
  /**
   * Send, or Stop while a reply is written: the live page swaps one button
   * for the other (the Stop button exists only while streaming).
   */
  const showStop = (stop: boolean): void => {
    streaming = stop;
    const actions = byId('composer-actions');
    const button = actions.querySelector(
      '[data-test-id="send-button"], [data-test-id="stop-button"]',
    );
    const next = document.createElement('button');
    next.setAttribute('data-test-id', stop ? 'stop-button' : 'send-button');
    next.setAttribute('aria-label', stop ? 'Stop response' : 'Send message');
    next.type = stop ? 'button' : 'submit';
    next.textContent = stop ? 'stop' : 'send';
    if (button) button.replaceWith(next);
    else actions.append(next);
  };

  /**
   * The composer as Lexical keeps it (live, 27 Dec 2026): its own model of
   * paragraphs, changed only by beforeinput events it handles itself
   * (typed or dispatched) and by paste, and rendered back over anything
   * else that changed the DOM (execCommand('insertText') reverts, as live).
   * The prompt Gemini sends is its own state, which follows typing and
   * paste only (live probe, 27 Dec 2026): a dispatched beforeinput changes
   * what the composer shows, not what is sent.
   */
  let model: string[] = [''];
  let prompt = '';
  interface Point {
    readonly line: number;
    readonly offset: number;
  }
  const renderComposer = (caret: Point | null): void => {
    const el = editor();
    el.replaceChildren(
      ...model.map((line) => {
        const p = document.createElement('p');
        if (line === '') p.append(document.createElement('br'));
        else p.textContent = line;
        return p;
      }),
    );
    if (caret === null || document.activeElement !== el) return;
    const p = el.children[caret.line];
    const text = p?.firstChild;
    const range = document.createRange();
    if (text instanceof Text) range.setStart(text, caret.offset);
    else if (p) range.setStart(p, 0);
    else return;
    range.collapse(true);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };
  /** Where a DOM position is in the model. */
  const pointOf = (node: Node | null, offset: number): Point => {
    const el = editor();
    if (node === el) {
      return offset >= el.children.length
        ? {
            line: model.length - 1,
            offset: (model[model.length - 1] ?? '').length,
          }
        : { line: offset, offset: 0 };
    }
    const p =
      node?.nodeType === Node.ELEMENT_NODE && (node as Element).tagName === 'P'
        ? (node as Element)
        : (node?.parentElement?.closest('p') ?? null);
    const line = p ? Array.prototype.indexOf.call(el.children, p) : -1;
    if (line < 0) {
      return {
        line: model.length - 1,
        offset: (model[model.length - 1] ?? '').length,
      };
    }
    const within = node instanceof Text ? offset : 0;
    return { line, offset: Math.min(within, (model[line] ?? '').length) };
  };
  const before = (a: Point, b: Point): boolean =>
    a.line < b.line || (a.line === b.line && a.offset <= b.offset);
  /** Removes [start, end) from the model; the caret is at start. */
  const cut = (start: Point, end: Point): Point => {
    const head = (model[start.line] ?? '').slice(0, start.offset);
    const tail = (model[end.line] ?? '').slice(end.offset);
    model.splice(start.line, end.line - start.line + 1, head + tail);
    return start;
  };
  const clearEditor = (): void => {
    model = [''];
    prompt = '';
    renderComposer(null);
  };
  const lexicalEditor = (): void => {
    const el = editor();
    let handled = false;
    el.addEventListener('beforeinput', (event) => {
      const selection = getSelection();
      if (!selection || selection.rangeCount === 0) return;
      const range = selection.getRangeAt(0);
      let start = pointOf(range.startContainer, range.startOffset);
      let end = pointOf(range.endContainer, range.endOffset);
      if (!before(start, end)) [start, end] = [end, start];
      const collapsed = start.line === end.line && start.offset === end.offset;
      let caret: Point;
      switch (event.inputType) {
        case 'insertText': {
          caret = cut(start, end);
          const data = event.data ?? '';
          const line = model[caret.line] ?? '';
          model[caret.line] =
            line.slice(0, caret.offset) + data + line.slice(caret.offset);
          caret = { line: caret.line, offset: caret.offset + data.length };
          break;
        }
        case 'insertParagraph':
        case 'insertLineBreak': {
          caret = cut(start, end);
          const line = model[caret.line] ?? '';
          model.splice(
            caret.line,
            1,
            line.slice(0, caret.offset),
            line.slice(caret.offset),
          );
          caret = { line: caret.line + 1, offset: 0 };
          break;
        }
        case 'deleteContentBackward': {
          if (!collapsed) caret = cut(start, end);
          else if (start.offset > 0) {
            caret = cut({ line: start.line, offset: start.offset - 1 }, start);
          } else if (start.line > 0) {
            const prev = model[start.line - 1] ?? '';
            caret = cut({ line: start.line - 1, offset: prev.length }, start);
          } else caret = start;
          break;
        }
        default:
          return;
      }
      event.preventDefault();
      renderComposer(caret);
      if (!event.isTrusted) return;
      prompt = model.join('\n');
      handled = true;
      // Lexical's edits end in an input event, as typing does live.
      el.dispatchEvent(
        new InputEvent('input', {
          inputType: event.inputType,
          data: event.data,
          bubbles: true,
        }),
      );
    });
    el.addEventListener('paste', (event) => {
      const data = event.clipboardData?.getData('text/plain');
      if (data === undefined) return;
      event.preventDefault();
      const selection = getSelection();
      if (!selection || selection.rangeCount === 0) return;
      const range = selection.getRangeAt(0);
      let start = pointOf(range.startContainer, range.startOffset);
      let end = pointOf(range.endContainer, range.endOffset);
      if (!before(start, end)) [start, end] = [end, start];
      const caret = cut(start, end);
      const line = model[caret.line] ?? '';
      const pasted = data.replace(/\r\n?/g, '\n').split('\n');
      const last = pasted.length - 1;
      pasted[0] = line.slice(0, caret.offset) + (pasted[0] ?? '');
      const offset = (pasted[last] ?? '').length;
      pasted[last] = (pasted[last] ?? '') + line.slice(caret.offset);
      model.splice(caret.line, 1, ...pasted);
      renderComposer({ line: caret.line + last, offset });
      prompt = model.join('\n');
      handled = true;
      el.dispatchEvent(
        new InputEvent('input', {
          inputType: 'insertFromPaste',
          bubbles: true,
        }),
      );
    });
    el.addEventListener('input', () => {
      // A DOM change Lexical did not make (no beforeinput it handled, as
      // with execCommand): its own text is put back.
      if (!handled) renderComposer(null);
      handled = false;
    });
  };

  const startEdit = (container: Element, index: number): void => {
    const fragment = template('tpl-edit').content.cloneNode(true);
    if (!(fragment instanceof DocumentFragment)) return;
    const node = fragment.querySelector('[data-test-id="user-query"]');
    const box = node?.querySelector('textarea');
    const update = node?.querySelector('[data-testid="user-turn-edit-submit"]');
    const cancel = node?.querySelector('[data-testid="user-turn-edit-cancel"]');
    if (!node || !(box instanceof HTMLTextAreaElement) || !update) return;
    box.value = stored[index]?.text ?? '';
    const submit = (): void => {
      const prompt = box.value;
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
      const container = node.querySelector('[data-test-id="user-query"]');
      node
        .querySelector('[data-testid="user-turn-edit-button"]')
        ?.addEventListener('click', () => {
          if (container) startEdit(container, index);
        });
      thread.append(node);
      return;
    }
    const slot = node.querySelector('[data-slot]');
    const section = node.querySelector('[data-test-id="model-response"]');
    section?.setAttribute('data-turn-status', 'streaming');
    node
      .querySelector('[data-testid="response-regenerate-button"]')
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
    const finish = (): void => {
      if (slot) slot.textContent = message.text;
      setTimeout(() => {
        section?.setAttribute('data-turn-status', 'settled');
        showStop(false);
      }, 300);
    };
    if (replyHold !== null) replyHold.push(finish);
    else setTimeout(finish, 100);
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
    const text = prompt;
    if (!text.trim()) return;
    clearEditor();
    const startedIn = current;
    void streamSend(text).then(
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
    if (target?.closest('[data-test-id="send-button"]')) {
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
  // The composer is a form: a submit never navigates (sends go by click
  // and Enter, as on the site).
  document.addEventListener('submit', (event) => {
    event.preventDefault();
  });
  addEventListener('popstate', show);
  addEventListener('pageshow', (event) => {
    api.pageshows.push(event.persisted);
  });
  setInterval(() => void sync(), 1000);
  lexicalEditor();
  clearEditor();
  showStop(false);
  show();
}

/** The script the copy serves: `geminiPageMain` as written, run at once. */
export function geminiPageScript(): string {
  return `(${geminiPageMain.toString()})();`;
}
