import type { DecodedField } from '@/src/core/net/form-body.ts';

export type SiteId = 'chatgpt' | 'gemini' | 'claude';

/** 'main' is the page's prompt composer; 'edit' edits an earlier message. */
export type ComposerKind = 'main' | 'edit';

/** One place where the user writes and sends a prompt. */
export interface Composer {
  readonly kind: ComposerKind;
  /** The editor (textarea or contenteditable), or null if it is gone. */
  getEditor(): HTMLElement | null;
  /** The prompt exactly as the site will send it. */
  readPrompt(): string;
  /**
   * Replaces the prompt through the site's own input handling. Resolves only
   * once the editor reads back exactly `text`; rejects otherwise.
   */
  writePrompt(text: string): Promise<void>;
  getSendButton(): HTMLElement | null;
  /** Sends the current prompt. Throws if the site is not ready to send. */
  triggerSend(): void;
}

/**
 * Everything site-specific lives behind this interface, so a site change is a
 * one-file fix in the matching adapter.
 */
export interface SiteAdapter {
  readonly id: SiteId;
  matches(url: URL): boolean;
  /** The page's main composer, or null if it is not rendered. */
  getMainComposer(): Composer | null;
  /**
   * The composer an event target belongs to (its editor, send button or
   * form), or null when the target is not part of any composer.
   */
  composerFor(target: EventTarget | null): Composer | null;
  /** Conversation ID from the URL; null for a new chat. */
  getConversationId(): string | null;
  /**
   * User and assistant message elements in document order, outermost match
   * only. Limited to `within` when given.
   */
  getMessageContainers(within?: ParentNode): HTMLElement[];
  /** The message element containing `node`, or null outside messages. */
  getMessageContainer(node: Node): HTMLElement | null;
  isAssistantMessage(el: HTMLElement): boolean;
  /**
   * Optional site signal that an assistant reply has finished streaming.
   * Without it, a reply counts as finished after a quiet period.
   */
  isReplyComplete?(container: HTMLElement): boolean;
  /**
   * The editable root of a card editor on a reply (e.g. ChatGPT's writing
   * card) that `target` is in, or null. Composers and edit boxes are not
   * cards. Card editors are only ever read, never changed.
   */
  cardEditorFor?(target: EventTarget | null): HTMLElement | null;
  /** A card editor's text, paragraphs separated by blank lines. */
  readCardText?(editor: HTMLElement): string;
  /**
   * Where the site shows chat titles it generated or the user gave
   * (sidebar rows, the chat header), for restoring them (P8.4).
   */
  readonly titleSurfaces?: TitleSurfaces;
  /**
   * Cards the site can send as email itself (ChatGPT's email cards with
   * Connect email): their containers, whose recipient line holds the
   * stand-in address the site would send to (P9.2 warning).
   */
  readonly emailCards?: string;
  /**
   * The whole block of an email card (its header, recipient line and own
   * controls such as Connect email, around the editor `emailCards`
   * matches), where its recipient is looked for and below which its
   * warning goes. Without it, the container itself.
   */
  emailCardBlock?(card: Element): Element;
  /**
   * Drafts in replies that the site can hand to another service itself
   * (claude.ai's email drafts with "Send via Gmail"): plain form fields, so
   * neither the restorer nor the card-editor view reaches them. Their text
   * is read from the fields; nothing in them is changed.
   */
  draftCards?(root: ParentNode): DraftCard[];
  /**
   * The site's chat-rename fields (selectors), whose save goes through a
   * masked rename (SiteNetRules.renames): only these are shown with the
   * real title. Absent until a live capture names them, which keeps the
   * rename box as the site fills it (P9.2 fix).
   */
  readonly renameInputs?: string;
}

/**
 * Chat titles on screen: elements whose text is a title, and attributes
 * that repeat it (tooltips, accessible names). Display only: nothing the
 * site reads back (links, IDs, keys) is ever listed.
 */
export interface TitleSurfaces {
  /** Elements whose whole text is a chat title. */
  readonly text: readonly string[];
  /** Elements and the attribute on them that holds a title. */
  readonly attributes: readonly {
    readonly selector: string;
    readonly attribute: 'aria-label' | 'title' | 'data-tip';
  }[];
}

/** A site surface whose writes carry text the user typed. */
export type WriteSurface = 'message' | 'writing-block';

/**
 * A write endpoint the adapter knows exactly: which request it is and where
 * in the body the user's text is.
 */
export interface NetEndpoint {
  readonly surface: WriteSurface;
  matches(url: URL, method: string): boolean;
  /**
   * The user's text in a parsed body, or null when the body does not have
   * the expected shape (then the free-text selection checks it).
   */
  userTexts(body: unknown): string[] | null;
  /**
   * For a form body sent as text: the decoded fields that hold the user's
   * text (src/core/net/form-body.ts), or null when the body does not have
   * the expected shape. The free-text selection runs over every field too.
   */
  formFields?(fields: readonly DecodedField[]): DecodedField[] | null;
  /**
   * The decoded-field paths (and the fields under them) the full check
   * reads, e.g. "f.req:2.1"; every other user text gets the synchronous
   * checks only. Null or absent: the full check reads all of the user's
   * text.
   */
  readonly fullCheckPaths?: readonly string[] | null;
  /**
   * The prompt field identifies itself (src/core/net/prompt-field.ts): of
   * the fields `formFields` selects, only the one matching a text this tab
   * sent (else the learned path, `fullCheckPaths`, the longest text) gets
   * tier 1 and the full check; the rest get tier 2 only.
   */
  readonly selfIdentify?: boolean;
  /** Dot paths of nested objects whose key names the dev log shows. */
  readonly loggedObjects: readonly string[];
  /**
   * The endpoint's path also carries other traffic (Gemini's
   * executeGraphqlStream): a body that is one readable form is a message
   * only when `formFields` finds the prompt; a form it does not recognise
   * is the site's background write (tier 2 only, silent). A body that is
   * not one readable form, or a form `unreadable` rejects (a message whose
   * nested JSON does not parse), is blocked.
   */
  readonly otherTraffic?: {
    unreadable(fields: readonly DecodedField[]): boolean;
  };
}

/**
 * A first-party write known to carry no user text. Every entry is exact
 * (one path and method) and documents the evidence in a comment; it never
 * depends on anything the page controls. Tier 2 still checks it.
 */
export interface NetSkip {
  matches(url: URL, method: string): boolean;
}

/**
 * A first-party write the site makes on its own (analytics, telemetry,
 * anti-abuse checks), known by its endpoint and body shape from evidence
 * (a comment on each entry). It is checked and blocked exactly like any
 * other write; only the notice is left out, since the user did not cause it.
 */
export interface NetBackground {
  matches(url: URL, method: string): boolean;
  /**
   * What the net checks: 'full' (default) like any write (tier 1 and the
   * full check, blocked silently); 'tier2' only values masked in this tab
   * (machine data such as RUM and event batches, where the detectors and
   * NER find false positives and long bodies would hold other checks).
   */
  readonly checks?: 'full' | 'tier2';
}

/**
 * How the request safety net reads a site's requests. Pure data and
 * functions: the MAIN-world net uses them without any page DOM.
 *
 * Every first-party write (a request that sends data to the site itself)
 * is checked for text the user typed: known endpoints by their extractor,
 * any other by the free-text selection (src/core/net/user-text.ts), so a
 * new site feature is checked from the day it appears.
 */
export interface SiteNetRules {
  /** True for a request that sends data to the site itself. */
  isFirstPartyWrite(url: URL, method: string): boolean;
  /** Known endpoints, tried in order. */
  readonly endpoints: readonly NetEndpoint[];
  /** First-party writes known to carry no user text. */
  readonly skip: readonly NetSkip[];
  /** The site's own background writes (no notice when blocked). */
  readonly background: readonly NetBackground[];
  /** Chat renames whose title is masked instead of blocked (P8.4). */
  readonly renames?: readonly NetRename[];
  /**
   * The site's file uploads (upload guard, 1.0.2), pinned from live
   * captures: a request matching one goes only when every file it carries
   * is one the user confirmed. First-party writes carrying a File (form
   * data, a File body) are treated the same way without an entry here.
   */
  readonly uploads?: readonly NetUpload[];
}

/** A pinned upload request: method, host and path. */
export interface NetUpload {
  readonly method: string;
  readonly host: RegExp;
  readonly path: RegExp;
}

/**
 * A chat rename the net may rewrite (owner, P8.4): the request is pinned
 * exactly (method, path, a JSON body that is one object with one string
 * field). The title is masked into the renamed chat and the body sent
 * with the stand-ins; any other shape is checked and blocked as before.
 */
export interface NetRename {
  readonly method: string;
  /**
   * The pinned rename in a request's parsed JSON body: the renamed
   * conversation's ID (from the path or the body), the title, and the body
   * with another title in its place; null when this request is not it.
   * Only exact shapes are read (every key known, nothing else in them).
   */
  read(url: URL, body: unknown): RenameShape | null;
}

/** A rename body the net may rewrite (src/net/rename.ts). */
export interface RenameShape {
  readonly conversation: string;
  readonly title: string;
  /** The same body with `title` in place of the one sent. */
  withTitle(title: string): unknown;
}

export type AdapterErrorCode =
  | 'editor-missing'
  | 'send-button-missing'
  | 'send-button-disabled'
  | 'send-button-stop'
  | 'write-mismatch';

/** Thrown by adapters; carries a fixed code and never any prompt text. */
export class AdapterError extends Error {
  readonly code: AdapterErrorCode;

  constructor(code: AdapterErrorCode) {
    super(code);
    this.name = 'AdapterError';
    this.code = code;
  }
}

/** A draft card of a reply (SiteAdapter.draftCards). */
export interface DraftCard {
  readonly element: HTMLElement;
  /** The draft as it reads: labelled fields ("Subject: …"), then the body. */
  readonly text: string;
  /** The service its send control names ("Gmail"), or null. */
  readonly sendVia: string | null;
}
