import type { DecodedField } from '@/src/core/net/form-body.ts';
import { isTokenShaped } from '@/src/core/net/user-text.ts';
import {
  cardText,
  elementOf,
  outermost,
  outermostMatches,
  proseMirrorComposer,
  queryFirst,
} from './common.ts';
import type {
  Composer,
  NetBackground,
  NetEndpoint,
  NetSkip,
  SiteAdapter,
  SiteNetRules,
} from './types.ts';

/**
 * gemini.google.com selectors (snapshots of 6 Dec 2026). Each list is
 * tried in order: the first entry is the hook seen in the snapshots, later
 * entries are fallbacks. Localised attributes (aria-label, button text) are
 * deliberately not used.
 */
const SELECTORS = {
  // The composer: Angular's input area holding a Quill editor.
  composerRoot: ['input-area-v2', 'input-container'],
  editor: [
    'rich-textarea .ql-editor[contenteditable="true"]',
    '[data-test-id="textarea-wrapper"] [contenteditable="true"]',
  ],
  // One button that is Send (class submit) or, while a reply streams,
  // Stop (class stop; its icon is named "stop").
  sendButton: [
    '[data-test-id="send-button-container"] .send-button button',
    '.send-button button',
  ],
  stopHost: ['.send-button.stop', 'mat-icon[data-mat-icon-name="stop"]'],
  // A sent prompt; while it is edited the container gets the edit-mode
  // class and holds a Quill editor with Cancel and Update.
  userMessage: ['user-query', '.user-query-container'],
  editContainer: [
    '.user-query-container.edit-mode',
    '.query-content.edit-mode',
  ],
  editEditor: ['.ql-editor[contenteditable="true"]'],
  editSaveButton: ['.update-button button'],
  // A reply: the message content and its markdown root.
  assistantMessage: ['model-response', 'message-content'],
  // The markdown root marks itself busy while a reply is written.
  replyBody: '.markdown[aria-busy]',
  // Canvas and other reply surfaces with their own editor (only read).
  editableRoot: ['[contenteditable="true"]', '[contenteditable=""]'],
} as const;

/**
 * Gemini's requests for the safety net (owner's discovery run, 9–10 Dec
 * 2026, marker typed into the prompt):
 * - Sends in a new chat, edits and regenerations: XHR POST to
 *   geminiweb-pa.clients6.google.com/…/processSession (live 12 Dec 2026:
 *   path /v1/<name>:processSession, a form whose first key is `count`,
 *   WebChannel framing); the prompt is in a form field as base64 (read as
 *   a protobuf message, src/core/net/protobuf.ts) or JSON.
 * - Chat rename: fetch POST gemini.google.com/_/BardChatUi/data/
 *   batchexecute, the text in the f.req JSON (JSON held in strings).
 * Other Google hosts (play.google.com/log, www.google.com/ccm/collect,
 * ogads-pa and waa-pa on clients6.google.com) carried no typed text; they
 * are not first-party writes here (tier 2 still checks them).
 */
const NET = {
  hosts: new Set(['gemini.google.com', 'geminiweb-pa.clients6.google.com']),
  messageHost: 'geminiweb-pa.clients6.google.com',
  /** Methods that send data; 'SEND' is a WebSocket message. */
  writeMethods: new Set(['POST', 'PUT', 'PATCH', 'SEND']),
  messagePath: /(?:^|[/:])processSession\/?$/,
} as const;

/**
 * Where the prompt is inside processSession's decoded fields (e.g.
 * "f.req:1.1"), confirmed live. The prompt field identifies itself (the
 * string matching the text this tab sent, src/core/net/prompt-field.ts);
 * this path is the fallback for a send the tab did not handle, after the
 * path learned from the page's last match. Null until a live run's
 * `net.prompt-field … by=match` line confirms it.
 */
export const GEMINI_PROMPT_FIELDS: readonly string[] | null = null;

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

/**
 * The user's text in processSession: every string of a decoded message
 * (a base64 protobuf, or JSON as WebChannel's `req<N>___data__` may carry
 * it) that is not a token (IDs, keys); null when the body has no message.
 */
export function processSessionFields(
  fields: readonly DecodedField[],
): DecodedField[] | null {
  const strings = fields.filter(
    (field) => field.kind === 'protobuf' || field.kind === 'json',
  );
  if (strings.length === 0) return null;
  return strings.filter((field) => !isTokenShaped(field.text));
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
    formFields: processSessionFields,
    fullCheckPaths: GEMINI_PROMPT_FIELDS,
    // Machine strings beside the prompt (tokens, IDs, labels, earlier
    // turns) get tier 2 only.
    selfIdentify: true,
    loggedObjects: [],
  },
];

/** Empty until a surface tour shows a write with evidence (see ChatGPT). */
const SKIP: readonly NetSkip[] = [];

/** Empty until the live log shows Gemini's own background writes. */
const BACKGROUND: readonly NetBackground[] = [];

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
};

/** Stop, not Send: the button's host has the stop class or icon. */
const isStopButton = (button: HTMLElement): boolean =>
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
  const rootComposers = new WeakMap<Element, Composer>();
  const composerOfRoot = (root: Element): Composer => {
    let composer = rootComposers.get(root);
    if (composer === undefined) {
      composer = proseMirrorComposer(doc, {
        kind: 'main',
        resolveEditor: () =>
          root.isConnected ? queryFirst(root, SELECTORS.editor) : null,
        resolveSendButton: () =>
          root.isConnected ? queryFirst(root, SELECTORS.sendButton) : null,
        isStopButton,
      });
      rootComposers.set(root, composer);
    }
    return composer;
  };

  /**
   * The composer root an element is in: the first selector that matches
   * an ancestor (input-area-v2, else its input-container), so every lookup
   * names the same root.
   */
  const rootOf = (el: Element): Element | null => {
    for (const selector of SELECTORS.composerRoot) {
      const root = el.closest(selector);
      if (root !== null) return root;
    }
    return null;
  };

  /** Every composer root on the page, by the same rule. */
  const mainRoots = (): Element[] => {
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
      composer = proseMirrorComposer(doc, {
        kind: 'edit',
        resolveEditor: () =>
          container.isConnected && container.matches(EDIT_CONTAINER)
            ? queryFirst(container, SELECTORS.editEditor)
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
     * Finished when its markdown root is no longer busy and the composer
     * shows Send, not Stop (the snapshots show aria-busy="false" on finished
     * replies; the busy state while streaming was not captured).
     */
    isReplyComplete(container) {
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
  };
}
