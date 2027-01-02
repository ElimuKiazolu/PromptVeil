import { collectJsonValues } from '@/src/core/net/checks.ts';
import {
  cardText,
  elementOf,
  outermost,
  outermostMatches,
  proseMirrorComposer,
  queryFirst,
  type ComposerParts,
} from './common.ts';
import { singleFieldRename } from './rename-shapes.ts';
import {
  type Composer,
  type NetEndpoint,
  type NetBackground,
  type NetRename,
  type NetUpload,
  type NetSkip,
  type SiteAdapter,
  type SiteNetRules,
  type TitleSurfaces,
} from './types.ts';

/**
 * ChatGPT selectors. Each list is tried in order: the first entry is the
 * current stable hook, later entries are fallbacks for older or variant
 * layouts. Localised attributes (aria-label) are deliberately not used.
 */
const SELECTORS = {
  // The main composer's form. In-app navigation (e.g. "New chat") can mount
  // a new composer while the previous one is still in the page, so every
  // event is resolved to the composer it happened in, never to the first
  // composer of the document.
  composerForm: ['form[data-chatgpt-composer]'],
  editor: [
    // Composer form marker plus the ProseMirror textbox inside it.
    'form[data-chatgpt-composer] [contenteditable="true"][role="textbox"]',
    // Earlier layouts gave the editor this id.
    '#prompt-textarea',
    '.ProseMirror[contenteditable="true"]',
  ],
  sendButton: [
    'form[data-chatgpt-composer] button[type="submit"]',
    // Earlier layouts.
    'button[data-testid="send-button"]',
    '#composer-submit-button',
  ],
  // The composer button in its "stop generating" state. While a reply
  // streams and the editor has text, the composer keeps its Send button
  // (clicking it queues the message); this hook is refused regardless.
  stopButton: ['[data-testid="stop-button"]'],
  // Editing a sent message replaces its bubble with a form inside the user
  // turn: a ProseMirror textbox, a Cancel button and a submit (Send) button.
  editForm: [
    '[data-chatgpt-search-unit-key$=":user"] form:not([data-chatgpt-composer])',
    // Earlier layouts.
    '[data-message-author-role="user"] form:not([data-chatgpt-composer])',
  ],
  editEditor: [
    '[contenteditable="true"][role="textbox"]',
    '.ProseMirror[contenteditable="true"]',
  ],
  editSendButton: ['button[type="submit"]'],
  userMessage: [
    // The user's message bubble.
    '[data-user-message-bubble="true"]',
    // Earlier layouts marked each message with its author role.
    '[data-message-author-role="user"]',
  ],
  assistantMessage: [
    // The rendered markdown of an assistant reply.
    '[data-markdown-text-style="assistant-message"]',
    // The reply renderer root inside it.
    '[data-dil-message-id]',
    // A Writing card reply: an editor view (ProseMirror) holding the
    // generated text. Recognised so its stand-ins are counted; the text is
    // editor-managed and never rewritten (see the restorer).
    '.writing-block-editor',
    // Earlier layouts.
    '[data-message-author-role="assistant"]',
  ],
  // Editors on replies the user can type into: the writing card's editor
  // view. Any other editable root inside a reply counts too (see
  // cardEditorFor).
  cardContainer: ['.writing-block-editor'],
  editableRoot: ['[contenteditable="true"]', '[contenteditable=""]'],
} as const;

/**
 * ChatGPT's requests for the safety net.
 *
 * - Messages: new messages and edits are POST /backend-api/f/conversation
 *   with action "next" and the text in messages[].content.parts; regenerate
 *   uses action "variant" with no messages; …/conversation/prepare is sent
 *   while typing. The un-prefixed path is the earlier form.
 * - Writing blocks (email and document cards in replies): every edit of a
 *   card is saved with a POST to a path ending in …/writing-blocks, body
 *   {conversation_id, message_id, updated_at, writing_block: {content
 *   (markdown), metadata: {subject, recipient, suggested_followups},
 *   variant}} (owner's live capture, P6.3).
 * Every other write to chatgpt.com is checked with the free-text selection.
 */
const NET = {
  hostname: 'chatgpt.com',
  /** Methods that send data; 'SEND' is a WebSocket message. */
  writeMethods: new Set(['POST', 'PUT', 'PATCH', 'SEND']),
  messagePath: /^\/backend-api\/(?:f\/)?conversation(?:\/prepare)?\/?$/,
  writingBlockPath:
    /^\/backend-api\/(?:[^/]+\/)*writing[-_]blocks?(?:\/[^/]+)?\/?$/,
} as const;

const USER_MESSAGE = SELECTORS.userMessage.join(', ');
const ASSISTANT_MESSAGE = SELECTORS.assistantMessage.join(', ');
const ANY_MESSAGE = `${USER_MESSAGE}, ${ASSISTANT_MESSAGE}`;
const EDIT_FORM = SELECTORS.editForm.join(', ');
const COMPOSER_FORM = SELECTORS.composerForm.join(', ');
const CARD_CONTAINER = SELECTORS.cardContainer.join(', ');
const EDITABLE_ROOT = SELECTORS.editableRoot.join(', ');

/** How far above its editor a writing card's block may start. */
const CARD_BLOCK_DEPTH = 8;

/**
 * A writing card's whole block: the nearest ancestor of its editor that
 * also holds the card's header (snapshot reply-writing-block.html: the
 * header with Copy and Open editor sits beside the editor's wrapper), and
 * with it the recipient line and Connect email, which are outside the
 * editor. Never a block holding another card. The editor itself when no
 * header is found.
 */
function writingCardBlock(card: Element): Element {
  let block: Element | null = card.parentElement;
  for (let depth = 0; block !== null && depth < CARD_BLOCK_DEPTH; depth += 1) {
    if (block.querySelectorAll(CARD_CONTAINER).length > 1) break;
    const header = block.querySelector(':scope header, :scope [role="banner"]');
    if (header !== null && !card.contains(header)) return block;
    block = block.parentElement;
  }
  return card;
}

const HOSTNAME = 'chatgpt.com';

/**
 * Matches /c/<id>, also when nested under /g/<gpt-or-project>/. IDs are
 * 8–128 characters, the vault's ChatGPT format (src/shared/conversation-id.ts).
 */
const CONVERSATION_PATH = /(?:^|\/)c\/([A-Za-z0-9-]{8,128})(?:\/|$)/;

/**
 * ChatGPT's own placeholder for a chat the server has not named yet: right
 * after the first send of an in-app "New chat" the URL shows
 * /c/local-chatgpt%3A<uuid> (live, 58ee498) until the real /c/<id> arrives.
 * Such a chat is still pending (TR-A5); any /c/ segment that is not a
 * server ID (other characters, a "local-" prefix) reads as no ID.
 */
const LOCAL_ID = /^local-/i;

export function conversationIdFromUrl(url: URL): string | null {
  const id = CONVERSATION_PATH.exec(url.pathname)?.[1] ?? null;
  return id === null || LOCAL_ID.test(id) ? null : id;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The user's message text: every string of each message's content. */
export function messageTexts(body: unknown): string[] | null {
  if (!isRecord(body)) return null;
  const { messages } = body;
  if (!Array.isArray(messages)) return null;
  const texts: string[] = [];
  for (const message of messages) {
    // Every string in each message's content counts, so text parts nested
    // in other part types are covered too.
    const content: unknown = isRecord(message) ? message.content : message;
    texts.push(...collectJsonValues(content));
  }
  return texts;
}

/**
 * The text of a saved writing block: its content and the subject,
 * recipient and suggested follow-ups of its metadata (any of these may be
 * missing; the content may not).
 */
export function writingBlockTexts(body: unknown): string[] | null {
  if (!isRecord(body)) return null;
  const block = body.writing_block;
  if (!isRecord(block) || typeof block.content !== 'string') return null;
  const texts = [block.content];
  const { metadata } = block;
  if (isRecord(metadata)) {
    for (const field of ['subject', 'recipient', 'suggested_followups']) {
      texts.push(...collectJsonValues(metadata[field]));
    }
  }
  return texts;
}

const ENDPOINTS: readonly NetEndpoint[] = [
  {
    surface: 'message',
    matches: (url, method) =>
      method === 'POST' && NET.messagePath.test(url.pathname),
    userTexts: messageTexts,
    loggedObjects: [],
  },
  {
    surface: 'writing-block',
    matches: (url, method) =>
      method !== 'SEND' && NET.writingBlockPath.test(url.pathname),
    userTexts: writingBlockTexts,
    loggedObjects: ['writing_block', 'writing_block.metadata'],
  },
];

/**
 * First-party writes known to carry no user text. Empty until the live
 * surface tour (P6.3) shows one with evidence; analytics are not skipped on
 * assumption (their events can carry page text). Each entry must be one
 * exact method and path, with the evidence in a comment above it.
 */
const SKIP: readonly NetSkip[] = [];

/**
 * ChatGPT's own background writes: checked and blocked like every write,
 * but never shown to the user, who did not cause them. Each entry names its
 * evidence; matched on first-party hosts only (isFirstPartyWrite).
 */
const BACKGROUND: readonly NetBackground[] = [
  // ChatGPT's telemetry under /ces/ (owner, live 19 Dec 2026, P8.4): Statsig
  // event batches POST /ces/v1/rgstr (gzip JSON {events, statsigMetadata};
  // @statsig/client-core 3.33.8 source, P6.3; the SDK stores failed batches
  // and retries them), POST /ces/v1/telemetry/intake (text) and POST
  // /ces/statsc/flush ({counters, histograms, client_type}). The full check
  // blocked rgstr and intake bodies with no user action. Owner decision, as
  // on claude.ai: tier 2 only (values masked in this tab), silent.
  {
    matches: (url, method) =>
      method === 'POST' && url.pathname.startsWith('/ces/'),
    checks: 'tier2',
  },
  // Telemetry intake: POST /v1/telemetry/intake, text body (live 3a9bcb0,
  // blocked with the Statsig batches, no user action).
  {
    matches: (url, method) =>
      method === 'POST' && url.pathname === '/v1/telemetry/intake',
  },
  // Anti-abuse checks before a message: POST /backend-api/sentinel/…, e.g.
  // chat-requirements/finalize with prepare_token, proofofwork, turnstile
  // (live 3a9bcb0, during an ordinary masked send).
  {
    matches: (url, method) =>
      method === 'POST' && url.pathname.startsWith('/backend-api/sentinel/'),
  },
];

/**
 * Chat renames (owner's live net.write line, 19 Dec 2026, P8.4): POST
 * /backend-api/conversation/id/<id>/rename with the JSON body {title}.
 */
const RENAME_PATH = /^\/backend-api\/conversation\/id\/([^/]+)\/rename\/?$/;

const RENAMES: readonly NetRename[] = [
  singleFieldRename(
    'POST',
    (url) => RENAME_PATH.exec(url.pathname)?.[1] ?? null,
    'title',
  ),
];

/**
 * Chat titles (owner's snapshots, 19 Dec 2026): each sidebar row's title
 * span (also on the active row, aria-current="page"), the row group's and
 * the row link's aria-label, and the header's title menu button.
 */
export const CHATGPT_TITLES: TitleSurfaces = {
  text: ['span[data-thread-title]', 'button[data-chat-title-menu]'],
  attributes: [
    {
      selector: '[data-sidebar-archive-chatgpt-id][aria-label]',
      attribute: 'aria-label',
    },
    {
      selector: 'a[data-interactive-row-link][aria-label]',
      attribute: 'aria-label',
    },
  ],
};

/**
 * File uploads (live capture, 2 Jan 2027, fictional TXT, PDF and PNG):
 * POST /backend-api/files (JSON: file name, size, type) answers with a
 * signed URL, the page PUTs the file's bytes there by XHR, then POST
 * /backend-api/files/process_upload_stream (JSON). The PUT carries the
 * file itself; the two JSON writes are checked like any other write.
 */
const UPLOADS: readonly NetUpload[] = [
  {
    method: 'PUT',
    host: /^[a-z0-9-]+\.oaiusercontent\.com$/u,
    path: /^\/files\/[^/]+\/raw$/u,
  },
];

const isChatGptHost = (hostname: string): boolean =>
  hostname === NET.hostname || hostname.endsWith(`.${NET.hostname}`);

/**
 * Request rules for the MAIN-world safety net. Methods arrive upper-cased
 * (src/net/request.ts).
 */
export const chatgptNetRules: SiteNetRules = {
  isFirstPartyWrite: (url, method) =>
    isChatGptHost(url.hostname) && NET.writeMethods.has(method),
  endpoints: ENDPOINTS,
  skip: SKIP,
  background: BACKGROUND,
  renames: RENAMES,
  uploads: UPLOADS,
};

/** The ChatGPT adapter: every optional SiteAdapter part is implemented. */
export type ChatGptAdapter = SiteAdapter &
  Required<Pick<SiteAdapter, 'cardEditorFor' | 'readCardText'>>;

const isStopButton = (button: HTMLElement): boolean =>
  SELECTORS.stopButton.some((selector) => button.matches(selector));

/** A ChatGPT composer: ProseMirror, with ChatGPT's stop button refused. */
function chatgptComposer(
  doc: Document,
  parts: Omit<ComposerParts, 'isStopButton'>,
): Composer {
  return proseMirrorComposer(doc, { ...parts, isStopButton });
}

export function createChatGptAdapter(doc: Document = document): ChatGptAdapter {
  const isInEditForm = (el: Element): boolean => el.closest(EDIT_FORM) !== null;

  // Fallback selectors must never pick up an edit box as the main editor.
  const mainEditor = (): HTMLElement | null =>
    queryFirst(doc, SELECTORS.editor, (el) => !isInEditForm(el));
  const mainSendButton = (): HTMLElement | null =>
    queryFirst(doc, SELECTORS.sendButton, (el) => !isInEditForm(el));

  /** Layouts without the form marker: the first main editor and button. */
  const legacyComposer = chatgptComposer(doc, {
    kind: 'main',
    resolveEditor: mainEditor,
    resolveSendButton: mainSendButton,
  });

  /**
   * One composer per main composer form, bound to that form: its editor
   * and Send button are looked up inside it on every call, so a composer
   * the page removed reports its editor missing (the send fails closed)
   * instead of reaching another composer.
   */
  const formComposers = new WeakMap<HTMLFormElement, Composer>();
  const composerOfForm = (form: HTMLFormElement): Composer => {
    let composer = formComposers.get(form);
    if (composer === undefined) {
      composer = chatgptComposer(doc, {
        kind: 'main',
        resolveEditor: () =>
          form.isConnected ? queryFirst(form, SELECTORS.editor) : null,
        resolveSendButton: () =>
          form.isConnected ? queryFirst(form, SELECTORS.sendButton) : null,
        resolveStopButton: () =>
          form.isConnected ? queryFirst(form, SELECTORS.stopButton) : null,
      });
      formComposers.set(form, composer);
    }
    return composer;
  };

  const mainForms = (): HTMLFormElement[] =>
    Array.from(doc.querySelectorAll<HTMLFormElement>(COMPOSER_FORM)).filter(
      (form) => !isInEditForm(form),
    );

  /** Hidden by the page (kept mounted while another composer shows). */
  const isHidden = (el: Element): boolean =>
    el.closest('[hidden], [inert], [aria-hidden="true"]') !== null;

  /**
   * The composer the user works in: the one holding the focus, else the
   * first one the page does not hide, else the first one.
   */
  const currentMainComposer = (): Composer | null => {
    const forms = mainForms();
    const active = doc.activeElement;
    const chosen =
      forms.find((form) => active !== null && form.contains(active)) ??
      forms.find((form) => !isHidden(form)) ??
      forms[0];
    if (chosen !== undefined) return composerOfForm(chosen);
    return mainEditor() ? legacyComposer : null;
  };

  const editComposer = (form: HTMLFormElement): Composer | null => {
    const editor = queryFirst(form, SELECTORS.editEditor);
    if (!editor) return null;
    return chatgptComposer(doc, {
      kind: 'edit',
      resolveEditor: () => (editor.isConnected ? editor : null),
      resolveSendButton: () =>
        form.isConnected ? queryFirst(form, SELECTORS.editSendButton) : null,
    });
  };

  return {
    id: 'chatgpt',

    matches: (url) => url.hostname === HOSTNAME,

    getMainComposer: currentMainComposer,

    composerFor(target) {
      const el = elementOf(target);
      if (!el) return null;

      // An edit box is checked first: its form is its own composer.
      const editForm = el.closest<HTMLFormElement>(EDIT_FORM);
      if (editForm) return editComposer(editForm);

      // The composer form the event happened in, whichever composer of
      // the page that is.
      const form = el.closest<HTMLFormElement>(COMPOSER_FORM);
      if (form) return composerOfForm(form);
      // With marked composers on the page, anything outside them (a card
      // editor, the page) is not a composer.
      if (mainForms().length > 0) return null;

      // Earlier layouts without the form marker: the first main editor.
      const editor = mainEditor();
      if (!editor) return null;
      const legacyForm = editor.closest('form');
      const button = mainSendButton();
      const inMain =
        editor.contains(el) ||
        (legacyForm?.contains(el) ?? false) ||
        (button?.contains(el) ?? false);
      return inMain ? legacyComposer : null;
    },

    getConversationId: () => conversationIdFromUrl(new URL(doc.location.href)),

    // Outermost matches only; nested hooks belong to the same message.
    getMessageContainers: (within = doc) =>
      outermostMatches(within, ANY_MESSAGE),

    getMessageContainer(node) {
      const el = elementOf(node);
      return el ? outermost(el, ANY_MESSAGE) : null;
    },

    isAssistantMessage(el) {
      return el.closest(ASSISTANT_MESSAGE) !== null;
    },

    cardEditorFor(target) {
      const el = elementOf(target);
      const root = el?.closest<HTMLElement>(EDITABLE_ROOT) ?? null;
      if (root === null || this.composerFor(root) !== null) return null;
      if (root.closest(CARD_CONTAINER) !== null) return root;
      const message = outermost(root, ANY_MESSAGE);
      return message !== null && message.closest(ASSISTANT_MESSAGE) !== null
        ? root
        : null;
    },

    readCardText: cardText,
    titleSurfaces: CHATGPT_TITLES,
    emailCards: CARD_CONTAINER,
    emailCardBlock: writingCardBlock,
  };
}
