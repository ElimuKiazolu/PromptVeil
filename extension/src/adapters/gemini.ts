import type { DecodedField } from '@/src/core/net/form-body.ts';
import {
  cardText,
  elementOf,
  lexicalComposer,
  outermost,
  outermostMatches,
  proseMirrorComposer,
  queryFirst,
  textareaComposer,
} from './common.ts';
import type {
  Composer,
  NetBackground,
  NetEndpoint,
  NetRename,
  NetSkip,
  SiteAdapter,
  SiteNetRules,
  TitleSurfaces,
} from './types.ts';
import { hasExactKeys } from './rename-shapes.ts';

/**
 * gemini.google.com selectors. Two layouts: the redesign seen on 27 Dec
 * 2026 (a Lexical composer in a form, sections with test IDs; captured on
 * the live test profile) comes first, the Angular layout of the 6 Dec 2026
 * snapshots (Quill composer, custom elements) stays as the fallback, since
 * Google may still serve it. Localised attributes (aria-label, button
 * text) are deliberately not used.
 */
const SELECTORS = {
  // The composer: (2026-12-27) the form holding the Lexical editor; (6 Dec)
  // Angular's input area holding a Quill editor.
  composerRoot: ['input-area-v2', 'input-container'],
  composerEditor: '[data-test-id="prompt-input"][contenteditable="true"]',
  editor: [
    '[data-test-id="prompt-input"][contenteditable="true"]',
    'rich-textarea .ql-editor[contenteditable="true"]',
    '[data-test-id="textarea-wrapper"] [contenteditable="true"]',
  ],
  // (2026-12-27) Send and Stop are separate buttons, Stop shown while a
  // reply is written; (6 Dec) one button that is Send (class submit) or
  // Stop (class stop; its icon is named "stop").
  sendButton: [
    'button[data-test-id="send-button"]',
    '[data-test-id="send-button-container"] .send-button button',
    '.send-button button',
  ],
  stopHost: [
    '[data-test-id="stop-button"]',
    '.send-button.stop',
    'mat-icon[data-mat-icon-name="stop"]',
  ],
  // A sent prompt. (2026-12-27) editing replaces its bubble with an edit
  // form: a textarea, Cancel and Update; (6 Dec) the container gets the
  // edit-mode class and holds a Quill editor with Cancel and Update.
  userMessage: [
    '[data-test-id="user-query"]',
    'user-query',
    '.user-query-container',
  ],
  editContainer: [
    '[data-testid="user-turn-edit-form"]',
    '.user-query-container.edit-mode',
    '.query-content.edit-mode',
  ],
  editTextarea: 'textarea[data-testid="user-turn-edit-textarea"]',
  editEditor: ['.ql-editor[contenteditable="true"]'],
  editSaveButton: [
    'button[data-testid="user-turn-edit-submit"]',
    '.update-button button',
  ],
  // A reply: (2026-12-27) its section; (6 Dec) the message content.
  assistantMessage: [
    '[data-test-id="model-response"]',
    'model-response',
    'message-content',
  ],
  // (2026-12-27) the reply section's turn status: streaming, then settled.
  turnStatus: 'data-turn-status',
  // (6 Dec) the markdown root marks itself busy while a reply is written.
  replyBody: '.markdown[aria-busy]',
  // Canvas and other reply surfaces with their own editor (only read).
  editableRoot: ['[contenteditable="true"]', '[contenteditable=""]'],
} as const;

/**
 * Gemini's requests for the safety net (owner's capture, 26 Dec 2026; the
 * sends of earlier captures, StreamGenerate and processSession, no longer
 * fire):
 * - A send: XHR POST geminiweb-pa.clients6.google.com/v1/
 *   executeGraphqlStream, a form (count, ofs, req0___data__) whose
 *   req<N>___data__ is JSON {start: {…, variablesJson}} with variablesJson
 *   a JSON string holding input.request.query.text (the prompt) beside
 *   botguard fields, IDs and settings. The same path carries other
 *   traffic (its first POST holds the page's Authorization header in a
 *   form field), so a send is known by that structure only, never by the
 *   URL or operationName.
 * - A rename: fetch POST gemini.google.com/_/BardChatUi/graphql/schemas/
 *   GEMINI_WEB_GRAPHQL/executeQuery with JSON {querySignature, variables:
 *   {conversationId: "c_<hex>", title}}; GET calls to the path are reads.
 * - batchexecute (rpcids such as ESY5D) and the telemetry hosts
 *   (play.google.com/log, www.google.com/ccm/collect and
 *   /measurement/conversion, ogads-pa and waa-pa
 *   on clients6.google.com) carried no typed text: background writes.
 */
const NET = {
  hosts: new Set([
    'gemini.google.com',
    'geminiweb-pa.clients6.google.com',
    'play.google.com',
    'www.google.com',
    'ogads-pa.clients6.google.com',
    'waa-pa.clients6.google.com',
  ]),
  messageHost: 'geminiweb-pa.clients6.google.com',
  /** Methods that send data; 'SEND' is a WebSocket message. */
  writeMethods: new Set(['POST', 'PUT', 'PATCH', 'SEND']),
  messagePath: /^\/v1\/executeGraphqlStream\/?$/,
  renamePath:
    /^\/_\/BardChatUi\/graphql\/schemas\/GEMINI_WEB_GRAPHQL\/executeQuery\/?$/,
  batchPath: /^\/_\/BardChatUi\/data\/batchexecute\/?$/,
} as const;

/**
 * Where the prompt is in a send's decoded fields: the form key, ":j", the
 * JSON path down to variablesJson and on inside it. The prompt field also
 * identifies itself (src/core/net/prompt-field.ts); this path is where it
 * must be.
 */
export const GEMINI_PROMPT_FIELDS: readonly string[] = [
  'req0___data__:j.start.variablesJson.input.request.query.text',
];

/** A WebChannel request's data field ("req0___data__"). */
const DATA_FIELD = /^req\d+___data__$/;
/** The request object inside a send's variablesJson. */
const REQUEST_PATH =
  /^req\d+___data__:j\.start\.variablesJson\.input\.request$/;
const VARIABLES_PATH = /^req\d+___data__:j\.start\.variablesJson$/;
const PROMPT_PATH =
  /^req\d+___data__:j\.start\.variablesJson\.input\.request\.query\.text$/;

/**
 * A send's prompt: the query text of every request in the form that holds
 * input.request.query; null when no request does (other traffic).
 */
export function graphqlPromptFields(
  fields: readonly DecodedField[],
): DecodedField[] | null {
  const prompts = fields.filter(
    (field) => field.kind === 'json' && PROMPT_PATH.test(field.path),
  );
  return prompts.length > 0 ? prompts : null;
}

/**
 * A form the net must read but cannot: a data field that is not JSON, a
 * variablesJson string that does not parse (its keys would be listed at
 * its path), or a request with a query and no query text.
 */
export function graphqlUnreadable(fields: readonly DecodedField[]): boolean {
  const keysAt = (path: string): Set<string> =>
    new Set(
      fields
        .filter((field) => field.kind === 'json-key' && field.path === path)
        .map((field) => field.text),
    );
  for (const field of fields) {
    if (field.kind === 'value' && DATA_FIELD.test(field.path)) {
      const inside = `${field.path}:j`;
      if (!fields.some((other) => other.path.startsWith(inside))) return true;
    }
    if (field.kind === 'json' && VARIABLES_PATH.test(field.path)) {
      if (keysAt(field.path).size === 0) return true;
    }
    if (field.kind === 'json-key' && REQUEST_PATH.test(field.path)) {
      if (field.text !== 'query') continue;
      const text = `${field.path}.query.text`;
      if (!fields.some((f) => f.kind === 'json' && f.path === text)) {
        return true;
      }
    }
  }
  return false;
}

const ENDPOINTS: readonly NetEndpoint[] = [
  {
    surface: 'message',
    matches: (url, method) =>
      method === 'POST' &&
      url.hostname === NET.messageHost &&
      NET.messagePath.test(url.pathname),
    // The body is a form, not JSON.
    userTexts: () => null,
    formFields: graphqlPromptFields,
    fullCheckPaths: GEMINI_PROMPT_FIELDS,
    // Everything beside the prompt (botguard, IDs, settings) gets tier 2.
    selfIdentify: true,
    loggedObjects: [],
    otherTraffic: { unreadable: graphqlUnreadable },
  },
];

/** Empty until a surface tour shows a write with evidence (see ChatGPT). */
const SKIP: readonly NetSkip[] = [];

/**
 * Gemini's own background writes (owner's capture, 26 Dec 2026): tier 2
 * only (values masked in the tab and the tab's drafts), silent.
 */
const BACKGROUND: readonly NetBackground[] = [
  {
    // batchexecute RPCs fired during a send carried no typed text.
    matches: (url, method) =>
      method === 'POST' &&
      url.hostname === 'gemini.google.com' &&
      NET.batchPath.test(url.pathname),
    checks: 'tier2',
  },
  {
    // Logging and measurement hosts (discovery run, 9–10 Dec 2026;
    // /measurement/conversion after a send, live capture 27 Dec 2026: no
    // typed text, the full check had blocked its machine data).
    matches: (url) =>
      (url.hostname === 'play.google.com' && url.pathname.startsWith('/log')) ||
      (url.hostname === 'www.google.com' &&
        (url.pathname.startsWith('/ccm/collect') ||
          url.pathname.startsWith('/measurement/conversion'))) ||
      url.hostname === 'ogads-pa.clients6.google.com' ||
      url.hostname === 'waa-pa.clients6.google.com',
    checks: 'tier2',
  },
];

/** A conversation ID as the rename body writes it ("c_" + the URL's hex). */
const RENAME_CONVERSATION = /^c_([0-9a-f]{8,64})$/i;

/** The rename: exactly {querySignature, variables: {conversationId, title}}. */
const RENAMES: readonly NetRename[] = [
  {
    method: 'POST',
    read(url, body) {
      if (
        url.hostname !== 'gemini.google.com' ||
        !NET.renamePath.test(url.pathname) ||
        !hasExactKeys(body, ['querySignature', 'variables'])
      ) {
        return null;
      }
      const { querySignature, variables } = body;
      if (
        typeof querySignature !== 'string' ||
        !hasExactKeys(variables, ['conversationId', 'title'])
      ) {
        return null;
      }
      const { conversationId, title } = variables;
      if (typeof conversationId !== 'string' || typeof title !== 'string') {
        return null;
      }
      const id = RENAME_CONVERSATION.exec(conversationId)?.[1];
      if (id === undefined) return null;
      return {
        conversation: id.toLowerCase(),
        title,
        withTitle: (next) => ({
          querySignature,
          variables: { conversationId, title: next },
        }),
      };
    },
  },
];

/**
 * Chat titles (owner's snapshot, 26 Dec 2026): each row of the Recent
 * chats list shows its title in a bdi and repeats it in its menu button's
 * label ("More options for …"). The list is a nav inside side-navigation-v2
 * (26 Dec) or directly inside bard-sidenav (27 Dec redesign); its label is
 * localised, so the rows are found by their test IDs under either. Gemini
 * has no title outside the sidebar; links and data-conversation-id are
 * never listed.
 */
export const GEMINI_TITLES: TitleSurfaces = {
  // Rows sit in bard-sidenav (2026-12-27) or side-navigation-v2 (6 Dec).
  text: [
    'bard-sidenav div[data-test-id="conversation"] span[data-test-id="conversation-title"] > bdi',
    'side-navigation-v2 div[data-test-id="conversation"] span[data-test-id="conversation-title"] > bdi',
  ],
  attributes: [
    {
      selector:
        'bard-sidenav div[data-test-id="conversation"] button[data-test-id="actions-menu-button"]',
      attribute: 'aria-label',
    },
    {
      selector:
        'side-navigation-v2 div[data-test-id="conversation"] button[data-test-id="actions-menu-button"]',
      attribute: 'aria-label',
    },
  ],
};

/**
 * Request rules for the MAIN-world safety net. Methods arrive upper-cased
 * (src/net/request.ts).
 */
export const geminiNetRules: SiteNetRules = {
  isFirstPartyWrite: (url, method) =>
    NET.hosts.has(url.hostname) && NET.writeMethods.has(method),
  endpoints: ENDPOINTS,
  skip: SKIP,
  background: BACKGROUND,
  renames: RENAMES,
};

const USER_MESSAGE = SELECTORS.userMessage.join(', ');
const ASSISTANT_MESSAGE = SELECTORS.assistantMessage.join(', ');
const ANY_MESSAGE = `${USER_MESSAGE}, ${ASSISTANT_MESSAGE}`;
const EDIT_CONTAINER = SELECTORS.editContainer.join(', ');
const EDITABLE_ROOT = SELECTORS.editableRoot.join(', ');
const STOP_HOST = SELECTORS.stopHost.join(', ');

/**
 * Conversation URLs: /app/<hex>, also under /u/<n>/ (another signed-in
 * account). A new chat (/app) has none until Gemini moves to /app/<id>;
 * until then the chat is pending (TR-A5). Anything else (Gems, other
 * pages) reads as no ID.
 */
const CONVERSATION_PATH = /^(?:\/u\/\d{1,2})?\/app\/([0-9a-f]{8,64})\/?$/i;

export function conversationIdFromUrl(url: URL): string | null {
  return CONVERSATION_PATH.exec(url.pathname)?.[1]?.toLowerCase() ?? null;
}

/** Stop, not Send: the Stop button, or a host with the stop class or icon. */
const isStopButton = (button: HTMLElement): boolean =>
  button.matches('[data-test-id="stop-button"]') ||
  button.closest('.send-button.stop') !== null ||
  button.querySelector(STOP_HOST) !== null;

/** The Gemini adapter: every optional SiteAdapter part is implemented. */
export type GeminiAdapter = SiteAdapter &
  Required<
    Pick<SiteAdapter, 'cardEditorFor' | 'readCardText' | 'isReplyComplete'>
  >;

export function createGeminiAdapter(doc: Document = document): GeminiAdapter {
  /**
   * One composer per composer root, bound to it: its editor and Send
   * button are looked up inside it on every call, so a root the page
   * removed reports its editor missing (the send fails closed).
   */
  /** (2026-12-27) the form holding a Lexical composer, if `form` is one. */
  const isLexicalRoot = (form: Element | null): form is HTMLFormElement =>
    form instanceof HTMLFormElement &&
    form.querySelector(SELECTORS.composerEditor) !== null;

  const rootComposers = new WeakMap<Element, Composer>();
  const composerOfRoot = (root: Element): Composer => {
    let composer = rootComposers.get(root);
    if (composer === undefined) {
      // (2026-12-27) Lexical; (6 Dec) Quill, written like ProseMirror.
      const make = isLexicalRoot(root) ? lexicalComposer : proseMirrorComposer;
      composer = make(doc, {
        kind: 'main',
        resolveEditor: () =>
          root.isConnected ? queryFirst(root, SELECTORS.editor) : null,
        resolveSendButton: () =>
          root.isConnected ? queryFirst(root, SELECTORS.sendButton) : null,
        resolveStopButton: () =>
          root.isConnected ? queryFirst(root, SELECTORS.stopHost) : null,
        isStopButton,
      });
      rootComposers.set(root, composer);
    }
    return composer;
  };

  /**
   * The composer root an element is in: the form holding the Lexical
   * editor, else the first selector that matches an ancestor (input-area-v2,
   * else its input-container), so every lookup names the same root.
   */
  const rootOf = (el: Element): Element | null => {
    const form = el.closest('form');
    if (isLexicalRoot(form)) return form;
    for (const selector of SELECTORS.composerRoot) {
      const root = el.closest(selector);
      if (root !== null) return root;
    }
    return null;
  };

  /** Every composer root on the page, by the same rule. */
  const mainRoots = (): Element[] => {
    const forms = new Set<Element>();
    for (const editor of doc.querySelectorAll(SELECTORS.composerEditor)) {
      const form = editor.closest('form');
      if (isLexicalRoot(form)) forms.add(form);
    }
    if (forms.size > 0) return [...forms];
    for (const selector of SELECTORS.composerRoot) {
      const roots = outermostMatches(doc, selector);
      if (roots.length > 0) return roots;
    }
    return [];
  };

  const isHidden = (el: Element): boolean =>
    el.closest('[hidden], [inert], [aria-hidden="true"]') !== null;

  const editComposers = new WeakMap<Element, Composer>();
  const editComposer = (container: Element): Composer => {
    let composer = editComposers.get(container);
    if (composer === undefined) {
      // (2026-12-27) a textarea; (6 Dec) a Quill editor.
      const make =
        container.querySelector(SELECTORS.editTextarea) !== null
          ? textareaComposer
          : proseMirrorComposer;
      composer = make(doc, {
        kind: 'edit',
        resolveEditor: () =>
          container.isConnected && container.matches(EDIT_CONTAINER)
            ? queryFirst(container, [
                SELECTORS.editTextarea,
                ...SELECTORS.editEditor,
              ])
            : null,
        resolveSendButton: () =>
          container.isConnected
            ? queryFirst(container, SELECTORS.editSaveButton)
            : null,
        isStopButton,
      });
      editComposers.set(container, composer);
    }
    return composer;
  };

  /**
   * The edit box an element is in: the user message in edit mode (it holds
   * both the editor and the Update button), else the edit-mode content.
   */
  const isEditing = (el: Element): Element | null => {
    for (const selector of SELECTORS.editContainer) {
      const container = el.closest(selector);
      if (container !== null) return container;
    }
    return null;
  };

  return {
    id: 'gemini',

    matches: (url) => url.hostname === 'gemini.google.com',

    getMainComposer() {
      const roots = mainRoots();
      const active = doc.activeElement;
      const chosen =
        roots.find((root) => active !== null && root.contains(active)) ??
        roots.find((root) => !isHidden(root)) ??
        roots[0];
      return chosen === undefined ? null : composerOfRoot(chosen);
    },

    composerFor(target) {
      const el = elementOf(target);
      if (!el) return null;
      // An edit box: its editor, or its Update button (outside the editor).
      const editing = isEditing(el);
      if (editing) return editComposer(editing);
      const root = rootOf(el);
      return root === null ? null : composerOfRoot(root);
    },

    getConversationId: () => conversationIdFromUrl(new URL(doc.location.href)),

    // Outermost matches only; nested hooks belong to the same message.
    getMessageContainers: (within = doc) =>
      outermostMatches(within, ANY_MESSAGE),

    getMessageContainer(node) {
      const el = elementOf(node);
      return el ? outermost(el, ANY_MESSAGE) : null;
    },

    isAssistantMessage: (el) =>
      el.matches(ASSISTANT_MESSAGE) || el.closest(ASSISTANT_MESSAGE) !== null,

    /**
     * (2026-12-27) finished when the reply's section says settled and no
     * Stop button shows; (6 Dec) when its markdown root is no longer busy
     * and the composer shows Send, not Stop.
     */
    isReplyComplete(container) {
      const turn =
        container.closest(`[${SELECTORS.turnStatus}]`) ??
        container.querySelector(`[${SELECTORS.turnStatus}]`);
      if (turn !== null) {
        return (
          turn.getAttribute(SELECTORS.turnStatus) === 'settled' &&
          doc.querySelector(STOP_HOST) === null
        );
      }
      const body = container.matches(SELECTORS.replyBody)
        ? container
        : container.querySelector(SELECTORS.replyBody);
      if (body?.getAttribute('aria-busy') !== 'false') return false;
      return doc.querySelector('.send-button.stop') === null;
    },

    cardEditorFor(target) {
      const el = elementOf(target);
      const root = el?.closest<HTMLElement>(EDITABLE_ROOT) ?? null;
      if (root === null || this.composerFor(root) !== null) return null;
      // Any editor inside a reply (Canvas and other reply surfaces).
      const message = outermost(root, ANY_MESSAGE);
      return message !== null && this.isAssistantMessage(message) ? root : null;
    },

    readCardText: cardText,

    titleSurfaces: GEMINI_TITLES,
  };
}
