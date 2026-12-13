/**
 * The page script of the local gemini.google.com copy. `geminiPageMain`
 * runs in the browser: the harness serves its source (`geminiPageScript()`),
 * so it must not use anything from this module's scope.
 *
 * It behaves like Gemini where the extension depends on it (snapshots of
 * 6 Dec 2026 and the owner's discovery run): a Quill composer (paragraphs
 * in .ql-editor) whose Send button turns into Stop while a reply is
 * written; sends, edits and regenerations go by XHR POST to
 * geminiweb-pa.clients6.google.com/v1/assistant:processSession (the live
 * path prints as /v1/:id) in WebChannel framing (owner's capture 6, 12 Dec
 * 2026: a form starting with `count`): count, ofs (messages sent before
 * on this channel), then req<N>___data__ per message; the prompt message
 * is a base64 protobuf message (discovery found the marker at form →
 * base64): 1 = {1: prompt, 2: language},
 * 2 = conversation ID ("" for a new chat), 3 = a request token, 4 = each
 * earlier turn {1: prompt, 2: reply} as the site stored it, 5 = machine
 * strings and numbers (a long token, IDs, a build label, the RPC name, a
 * JSON-shaped list). Requests the page makes itself (`processSession`)
 * put a JSON control message first, so their prompt is req1, not req0. A new chat at
 * /app moves to /app/<16 hex> 0.8 s after the first reply; replies carry
 * aria-busy="true" while written, then "false"; an Edit button turning a
 * prompt into a Quill edit box with Cancel and Update (Enter saves); a
 * Regenerate button on replies; a rename control (fetch POST
 * /_/BardChatUi/data/batchexecute with the title in f.req, JSON held in
 * strings, the form ending in "&"); and a Canvas panel (an editor) showing the last prompt as the
 * site received it.
 */
import type { PageApi } from './page.ts';

interface StoredMessage {
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

/** What the Gemini checks call on `window.__gemini`. */
export interface GeminiPageApi {
  /** Sends a processSession request made up by the page: 'sent'/'blocked'. */
  processSession(prompt: string): Promise<'sent' | 'blocked'>;
}

export function geminiPageMain(): void {
  const API =
    'https://geminiweb-pa.clients6.google.com/v1/assistant:processSession';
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
  const convs = byId('convs');
  const canvas = byId('canvas-editor');
  let current: string | null = null;
  /** The conversation as the site stored it (what it sends as history). */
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

  // Protobuf wire format: varints and length-delimited fields only.
  const varint = (value: number, out: number[]): void => {
    let rest = value;
    while (rest >= 0x80) {
      out.push((rest % 0x80) | 0x80);
      rest = Math.floor(rest / 0x80);
    }
    out.push(rest);
  };
  const field = (number: number, bytes: Uint8Array, out: number[]): void => {
    varint(number * 8 + 2, out);
    varint(bytes.length, out);
    for (const byte of bytes) out.push(byte);
  };
  const text = (value: string): Uint8Array => new TextEncoder().encode(value);
  const base64 = (bytes: Uint8Array): string => {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  };

  const number = (num: number, value: number, out: number[]): void => {
    varint(num * 8, out);
    varint(value, out);
  };
  /**
   * Machine strings like those beside the prompt in Gemini's request: a
   * long anti-abuse token (letters, digits, - and _), a standard-base64
   * blob, client and experiment labels, response and choice IDs, a client
   * build label, the RPC name and a JSON-shaped option list.
   * Made from a fixed seed, so every run sends the same ones.
   */
  const machine = ((): readonly string[] => {
    const alphabet =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let seed = 20261212;
    const token = (length: number): string => {
      let out = '';
      for (let i = 0; i < length; i += 1) {
        seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
        out += alphabet[(seed >>> 16) % alphabet.length] ?? 'A';
      }
      return out;
    };
    // Standard base64 (with + / and padding), as nested serialised data.
    const blob = (length: number): string =>
      `${token(length)}==`.replace(/-/g, '+').replace(/_/g, '/');
    return [
      `!${token(180)}`,
      blob(86),
      'Bard Frontend Web',
      'Search Grounding Experiment Arm',
      `rc_${token(16)}`,
      `r_${token(16)}`,
      'boq_assistant-bard-web-server_20261208.07_p0',
      'BardFrontendService.StreamGenerate',
      '[null,[1,0],"en-GB",null,[[2]],"Europe/London"]',
      token(64),
    ];
  })();

  /** Messages sent on the channel so far (WebChannel's `ofs`). */
  let offset = 0;

  /**
   * The processSession body for a prompt and the stored turns before it;
   * with `lead`, a JSON control message goes first (the prompt is req1).
   */
  const body = (
    prompt: string,
    history: readonly StoredMessage[],
    lead: boolean,
  ): string => {
    const head: number[] = [];
    field(1, text(prompt), head);
    field(2, text('en'), head);
    const out: number[] = [];
    field(1, Uint8Array.from(head), out);
    field(2, text(current ?? ''), out);
    field(3, text('AKrAJMronikZ9wjjzmuDEwNsZvqLakd63Q'), out);
    const extra: number[] = [];
    machine.forEach((value, index) => {
      field(index + 1, text(value), extra);
    });
    number(8, 1765497600, extra);
    number(9, 3, extra);
    field(5, Uint8Array.from(extra), out);
    for (let i = 0; i + 1 < history.length; i += 2) {
      const user = history[i];
      const reply = history[i + 1];
      if (user?.role !== 'user' || reply?.role !== 'assistant') continue;
      const turn: number[] = [];
      field(1, text(user.text), turn);
      field(2, text(reply.text), turn);
      field(4, Uint8Array.from(turn), out);
    }
    const messages = lead
      ? ['[[1,"noop"],null,"bard-ka"]', base64(Uint8Array.from(out))]
      : [base64(Uint8Array.from(out))];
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

  /** Sends by XHR, as Gemini does; resolves with the conversation's ID. */
  const processSession = (
    prompt: string,
    history: readonly StoredMessage[],
    lead = false,
  ): Promise<string> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', API);
      xhr.setRequestHeader(
        'content-type',
        'application/x-www-form-urlencoded;charset=UTF-8',
      );
      xhr.onload = () => {
        const answer = JSON.parse(xhr.responseText) as { conversation: string };
        resolve(answer.conversation);
      };
      xhr.onerror = () => {
        reject(new Error('processSession failed'));
      };
      xhr.send(body(prompt, history, lead));
    });

  const gemini: GeminiPageApi = {
    processSession: (prompt) =>
      processSession(prompt, stored, true).then(
        () => 'sent' as const,
        () => 'blocked' as const,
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
      // An edit re-asks from that turn: the turns before it are history.
      void processSession(prompt, stored.slice(0, index)).then(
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
        void processSession(prompt, stored.slice(0, index - 1)).then(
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

  const list = async (): Promise<void> => {
    const ids = (await (await fetch('/api/e2e/list')).json()) as string[];
    convs.replaceChildren();
    for (const id of ids) {
      const a = document.createElement('a');
      a.href = `/app/${id}`;
      a.textContent = id;
      convs.append(a);
    }
  };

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
    void processSession(prompt, stored).then(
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
      const inner = JSON.stringify([null, [[`c_${current}`, title]]]);
      const freq = JSON.stringify([[['MUAZcd', inner, null, 'generic']]]);
      void fetch(
        '/_/BardChatUi/data/batchexecute?rpcids=MUAZcd&source-path=/app',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
          },
          body: `f.req=${encodeURIComponent(freq)}&at=${encodeURIComponent('AJvLN6xQ2pZ:1765497600000')}&`,
        },
      ).then(
        () => api.renames.push('saved'),
        () => api.renames.push('failed'),
      );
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
