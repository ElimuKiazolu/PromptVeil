import { collectJsonValues } from '@/src/core/net/checks.ts';
import {
  cardText,
  elementOf,
  outermost,
  outermostMatches,
  proseMirrorComposer,
  queryFirst,
  textareaComposer,
} from './common.ts';
import { singleFieldRename } from './rename-shapes.ts';
import type {
  Composer,
  DraftCard,
  NetBackground,
  NetEndpoint,
  NetRename,
  NetSkip,
  SiteAdapter,
  SiteNetRules,
  TitleSurfaces,
} from './types.ts';

/**
 * claude.ai selectors (snapshots of 6–8 Dec 2026). Each list is tried in
 * order: the first entry is the stable hook seen in the snapshots, later
 * entries are fallbacks. Localised attributes (aria-label, button text) are
 * deliberately not used.
 */
const SELECTORS = {
  // The composer: a form holding the ChatComposer fieldset (data-form "new"
  // on a new chat, "reply" in a conversation).
  composerForm: ['form[data-composer-card-holder]'],
  // A tiptap (ProseMirror) editor.
  editor: [
    '[data-testid="chat-input"][contenteditable="true"]',
    '[data-composer-editor][contenteditable="true"]',
    '[data-cds="ChatComposerEditor"] [contenteditable="true"][role="textbox"]',
  ],
  // The send slot holds the Send button (type submit, disabled while the
  // editor is empty) or, while a reply streams, the Stop button.
  sendButton: [
    'button[data-testid="chat-input-send"]',
    '[data-cds-part="send-slot"] button[type="submit"]',
  ],
  stopButton: ['[data-testid="chat-input-stop"]'],
  // A sent user message; while it is edited it holds a textarea with
  // Cancel (a ghost button) and Save.
  userMessage: ['[data-cds="UserMessage"]', '[data-testid="user-message"]'],
  editArea: ['textarea'],
  // Save: the edit row's button that is not a ghost (Cancel is one); the
  // row has no other Button (the info tip is data-cds="InfoTip").
  editSaveButton: ['button[data-cds="Button"]:not([data-cds-ghost])'],
  messageActions: ['[data-cds="MessageActions"]'],
  assistantMessage: [
    '[data-cds="AssistantMessage"]',
    '[data-testid="assistant-message"]',
  ],
  // A reply marks whether it is still streaming.
  streaming: '[data-is-streaming]',
  // The document panel: a tiptap editor that the user and Claude both edit.
  // Recognised as a card editor (read only for PromptVeil; the request net
  // checks its saves).
  cardContainer: ['article[data-lfile-doc]'],
  // An email draft in a reply (owner's capture, 31 Dec 2026): a Tabs block
  // whose fields are textareas marked data-copy-as-text ("inline" for a
  // labelled one-line field such as the subject, "true" for the body),
  // each labelled by the <label> of its grid row, and next to it a split
  // button whose first button reads "Send via Gmail" (a button, not a link).
  draftSend: ['[data-cds="SplitDropdownButton"]'],
  draftTabs: ['[data-cds="Tabs"]'],
  draftField: ['textarea[data-copy-as-text]'],
  editableRoot: ['[contenteditable="true"]', '[contenteditable=""]'],
} as const;

/**
 * claude.ai's requests for the safety net (owner's capture, 7 Dec 2026).
 *
 * - Messages: POST /api/organizations/<org>/chat_conversations/<id>/
 *   completion with a JSON body {prompt, timezone, locale, model, …}; the
 *   reply streams back on the same request. Regenerations post to
 *   …/retry_completion. IDs are matched as patterns and never kept.
 *   The body also carries machine fields (owner's capture, 13 Dec 2026):
 *   parent_message_uuid, timezone, locale, model, effort, thinking_mode,
 *   turn_message_uuids, attachments, files, sync_sources,
 *   completion_request_id, rendering_mode, create_conversation_params
 *   ({name, model, flags}) and tools (definitions with name, description
 *   and input_schema). Only the prompt and attachment text get tier 1 and
 *   the full check; tool descriptions and settings get tier 2 only.
 * Every other write to claude.ai (conversation creation, renames, project
 * and style text, document saves) is checked with the free-text selection.
 */
const NET = {
  hostname: 'claude.ai',
  /** Methods that send data; 'SEND' is a WebSocket message. */
  writeMethods: new Set(['POST', 'PUT', 'PATCH', 'SEND']),
  messagePath:
    /^\/api\/organizations\/[^/]+\/chat_conversations\/[^/]+\/(?:retry_)?completion\/?$/,
} as const;

const USER_MESSAGE = SELECTORS.userMessage.join(', ');
const ASSISTANT_MESSAGE = SELECTORS.assistantMessage.join(', ');
const ANY_MESSAGE = `${USER_MESSAGE}, ${ASSISTANT_MESSAGE}`;
const COMPOSER_FORM = SELECTORS.composerForm.join(', ');
const CARD_CONTAINER = SELECTORS.cardContainer.join(', ');
const EDITABLE_ROOT = SELECTORS.editableRoot.join(', ');
const MESSAGE_ACTIONS = SELECTORS.messageActions.join(', ');
const DRAFT_SEND = SELECTORS.draftSend.join(', ');
const DRAFT_TABS = SELECTORS.draftTabs.join(', ');
const DRAFT_FIELD = SELECTORS.draftField.join(', ');
/** How far above its send control a draft's block may start. */
const DRAFT_DEPTH = 6;

/** A draft's send control's words ("Send via Gmail" → Gmail). */
const SEND_VIA = /^Send via (\S.{0,30})$/u;

/** The service a draft's send control names ("Send via Gmail" → Gmail). */
function sendViaOf(card: Element): string | null {
  for (const button of card.querySelectorAll('button')) {
    const name = SEND_VIA.exec(button.textContent.trim())?.[1];
    if (name !== undefined) return name;
  }
  return null;
}

/** A draft field's text, with its row's label for a one-line field. */
function draftFieldText(field: HTMLTextAreaElement): string {
  if (field.getAttribute('data-copy-as-text') !== 'inline') return field.value;
  const label = field.parentElement?.querySelector('label')?.textContent.trim();
  return label === undefined || label === ''
    ? field.value
    : `${label.replace(/:$/u, '')}: ${field.value}`;
}

/**
 * The send controls of drafts in replies: the split button, or (if
 * claude.ai shows the draft without one) any reply button reading
 * "Send via …".
 */
function draftSendControls(root: ParentNode): Element[] {
  const controls = [...root.querySelectorAll(DRAFT_SEND)];
  for (const button of root.querySelectorAll(
    `:is(${ASSISTANT_MESSAGE}) button`,
  )) {
    if (button.closest(DRAFT_SEND) !== null) continue;
    if (SEND_VIA.test(button.textContent.trim())) controls.push(button);
  }
  return controls;
}

/**
 * The email drafts in `root`'s replies (SiteAdapter.draftCards): from each
 * send control, the nearest block above it (within the reply) that holds
 * draft fields. With or without a recipient field or tabs, in any chat:
 * the page is read afresh on every call.
 */
export function claudeDraftCards(root: ParentNode): DraftCard[] {
  const out: DraftCard[] = [];
  for (const control of draftSendControls(root)) {
    const message = control.closest(ASSISTANT_MESSAGE);
    if (message === null) continue;
    let card: Element | null = control.parentElement;
    for (let depth = 0; card !== null && depth < DRAFT_DEPTH; depth += 1) {
      if (card === message || card.querySelector(DRAFT_FIELD) !== null) break;
      card = card.parentElement;
    }
    if (
      !(card instanceof HTMLElement) ||
      card.querySelector(DRAFT_FIELD) === null ||
      out.some((found) => found.element === card)
    ) {
      continue;
    }
    // Inside the tabs block when there is one (its hidden copies of the
    // text are not fields).
    const tabs = card.querySelector(DRAFT_TABS);
    const fields = [
      ...(tabs ?? card).querySelectorAll<HTMLTextAreaElement>(DRAFT_FIELD),
    ];
    if (fields.length === 0) continue;
    out.push({
      element: card,
      text: fields.map(draftFieldText).join('\n\n'),
      sendVia: sendViaOf(card),
    });
  }
  return out;
}

/**
 * Conversation URLs: /chat/<uuid>, also under a project. A new chat (/new,
 * the home page) has none until claude.ai moves to /chat/<uuid>; until then
 * the chat is pending (TR-A5). Anything that is not a UUID reads as no ID.
 */
const CONVERSATION_PATH =
  /(?:^|\/)chat\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/i;

export function conversationIdFromUrl(url: URL): string | null {
  return CONVERSATION_PATH.exec(url.pathname)?.[1]?.toLowerCase() ?? null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The completion fields that hold the user's text: the prompt (also in
 * another shape, blocks or parts) and text extracted from attached files.
 */
export const CLAUDE_PROMPT_FIELDS: readonly string[] = [
  'prompt',
  'attachments',
];

/** The user's message text: the completion request's prompt. */
export function completionTexts(body: unknown): string[] | null {
  if (!isRecord(body)) return null;
  const { prompt } = body;
  if (prompt === undefined) return null;
  // A prompt of another shape (blocks, parts) counts with every string.
  return collectJsonValues(prompt);
}

const ENDPOINTS: readonly NetEndpoint[] = [
  {
    surface: 'message',
    matches: (url, method) =>
      method === 'POST' && NET.messagePath.test(url.pathname),
    userTexts: completionTexts,
    fullCheckPaths: CLAUDE_PROMPT_FIELDS,
    selfIdentify: true,
    loggedObjects: [],
  },
];

/** Empty until a surface tour shows a write with evidence (see ChatGPT). */
const SKIP: readonly NetSkip[] = [];

/**
 * claude.ai's own analytics and telemetry (owner's live re-run, 15 Dec
 * 2026, P8.3 fix): machine data the detectors misread (a full check took
 * 12 s and blocked one for PHONE and BANK/IBAN) and long bodies that held
 * other checks behind them in the NER queue. Owner decision: tier 2 only
 * (values masked in this tab), silent. Matched on claude.ai hosts only
 * (isFirstPartyWrite).
 */
const BACKGROUND: readonly NetBackground[] = [
  // Real-user monitoring: POST /api/v2/rum, deflate-compressed text.
  {
    matches: (url, method) =>
      method === 'POST' && /^\/api\/v2\/rum\/?$/.test(url.pathname),
    checks: 'tier2',
  },
  // Event logging batches: POST /api/event_logging/v2/batch.
  {
    matches: (url, method) =>
      method === 'POST' &&
      /^\/api\/event_logging\/v2\/batch\/?$/.test(url.pathname),
    checks: 'tier2',
  },
  // Experience tracking: POST /api/organizations/<org>/experiences/track.
  {
    matches: (url, method) =>
      method === 'POST' &&
      /^\/api\/organizations\/[^/]+\/experiences\/track\/?$/.test(url.pathname),
    checks: 'tier2',
  },
];

/**
 * Chat renames (owner's live net.write line, 19 Dec 2026, P8.4): PUT
 * /api/organizations/<org>/chat_conversations/<id> with the JSON body
 * {name}.
 */
const RENAME_PATH =
  /^\/api\/organizations\/[^/]+\/chat_conversations\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

const RENAMES: readonly NetRename[] = [
  singleFieldRename(
    'PUT',
    (url) => RENAME_PATH.exec(url.pathname)?.[1]?.toLowerCase() ?? null,
    'name',
  ),
];

/**
 * Chat titles (owner's snapshots, 19 Dec 2026): each sidebar row's title
 * span, its tooltip (data-tip on the row) and its menu button's label
 * ("More options for …"); the header's title button (its text and "…,
 * rename chat") and its menu button (data-tip and aria-label).
 */
export const CLAUDE_TITLES: TitleSurfaces = {
  text: [
    'li[data-row] a[data-row-main-button] > span',
    '[data-testid="chat-header"] button[data-action="name"]',
  ],
  attributes: [
    { selector: 'li[data-row][data-tip]', attribute: 'data-tip' },
    {
      selector: 'li[data-row] button[data-action="row"]',
      attribute: 'aria-label',
    },
    {
      selector: '[data-testid="chat-header"] button[data-action="name"]',
      attribute: 'aria-label',
    },
    {
      selector: 'button[data-testid="chat-title-menu"]',
      attribute: 'data-tip',
    },
    {
      selector: 'button[data-testid="chat-title-menu"]',
      attribute: 'aria-label',
    },
  ],
};

const isClaudeHost = (hostname: string): boolean =>
  hostname === NET.hostname || hostname.endsWith(`.${NET.hostname}`);

/**
 * Request rules for the MAIN-world safety net. Methods arrive upper-cased
 * (src/net/request.ts).
 */
export const claudeNetRules: SiteNetRules = {
  isFirstPartyWrite: (url, method) =>
    isClaudeHost(url.hostname) && NET.writeMethods.has(method),
  endpoints: ENDPOINTS,
  skip: SKIP,
  background: BACKGROUND,
  renames: RENAMES,
};

const isStopButton = (button: HTMLElement): boolean =>
  SELECTORS.stopButton.some((selector) => button.matches(selector));

/** The claude.ai adapter: every optional SiteAdapter part is implemented. */
export type ClaudeAdapter = SiteAdapter &
  Required<
    Pick<
      SiteAdapter,
      'cardEditorFor' | 'readCardText' | 'isReplyComplete' | 'draftCards'
    >
  >;

export function createClaudeAdapter(doc: Document = document): ClaudeAdapter {
  /** The user message a textarea edits, or null for any other textarea. */
  const editMessageOf = (el: Element): HTMLElement | null => {
    const area = el.closest('textarea');
    if (area === null) return null;
    return area.closest<HTMLElement>(USER_MESSAGE);
  };

  /**
   * One composer per composer form, bound to it: its editor and Send button
   * are looked up inside it on every call, so a form the page removed
   * reports its editor missing (the send fails closed).
   */
  const formComposers = new WeakMap<HTMLFormElement, Composer>();
  const composerOfForm = (form: HTMLFormElement): Composer => {
    let composer = formComposers.get(form);
    if (composer === undefined) {
      composer = proseMirrorComposer(doc, {
        kind: 'main',
        resolveEditor: () =>
          form.isConnected ? queryFirst(form, SELECTORS.editor) : null,
        resolveSendButton: () =>
          form.isConnected ? queryFirst(form, SELECTORS.sendButton) : null,
        resolveStopButton: () =>
          form.isConnected ? queryFirst(form, SELECTORS.stopButton) : null,
        isStopButton,
      });
      formComposers.set(form, composer);
    }
    return composer;
  };

  const mainForms = (): HTMLFormElement[] =>
    Array.from(doc.querySelectorAll<HTMLFormElement>(COMPOSER_FORM));

  const isHidden = (el: Element): boolean =>
    el.closest('[hidden], [inert], [aria-hidden="true"]') !== null;

  const editComposer = (message: HTMLElement): Composer | null => {
    const area = queryFirst(message, SELECTORS.editArea);
    if (!(area instanceof HTMLTextAreaElement)) return null;
    return textareaComposer(doc, {
      kind: 'edit',
      resolveEditor: () => (area.isConnected ? area : null),
      resolveSendButton: () =>
        message.isConnected && area.isConnected
          ? queryFirst(
              message,
              SELECTORS.editSaveButton,
              (button) => button.closest(MESSAGE_ACTIONS) === null,
            )
          : null,
      isStopButton,
    });
  };

  return {
    id: 'claude',

    matches: (url) => url.hostname === NET.hostname,

    getMainComposer() {
      const forms = mainForms();
      const active = doc.activeElement;
      const chosen =
        forms.find((form) => active !== null && form.contains(active)) ??
        forms.find((form) => !isHidden(form)) ??
        forms[0];
      return chosen === undefined ? null : composerOfForm(chosen);
    },

    composerFor(target) {
      const el = elementOf(target);
      if (!el) return null;
      // An edit box: the user message holding the textarea. A click on its
      // Save button counts too (the button is outside the textarea).
      const editing = editMessageOf(el);
      if (editing) return editComposer(editing);
      const message = el.closest<HTMLElement>(USER_MESSAGE);
      if (message && queryFirst(message, SELECTORS.editArea) !== null) {
        return editComposer(message);
      }
      const form = el.closest<HTMLFormElement>(COMPOSER_FORM);
      return form ? composerOfForm(form) : null;
    },

    getConversationId: () => conversationIdFromUrl(new URL(doc.location.href)),

    // Outermost matches only; nested hooks belong to the same message.
    getMessageContainers: (within = doc) =>
      outermostMatches(within, ANY_MESSAGE),

    getMessageContainer(node) {
      const el = elementOf(node);
      return el ? outermost(el, ANY_MESSAGE) : null;
    },

    isAssistantMessage: (el) => el.closest(ASSISTANT_MESSAGE) !== null,

    isReplyComplete(container) {
      const marked = container.matches(SELECTORS.streaming)
        ? container
        : (container.closest(SELECTORS.streaming) ??
          container.querySelector(SELECTORS.streaming));
      return marked?.getAttribute('data-is-streaming') === 'false';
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
    draftCards: claudeDraftCards,
    titleSurfaces: CLAUDE_TITLES,
  };
}
