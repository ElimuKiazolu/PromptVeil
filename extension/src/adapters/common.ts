/**
 * Site-agnostic adapter building blocks: reading and writing ProseMirror
 * and textarea editors, and small DOM helpers. Each site's adapter holds
 * only its selectors and URL rules and composes these.
 */
import { AdapterError, type Composer, type ComposerKind } from './types.ts';

/** ProseMirror adds this <br> to keep empty blocks open; it is not content. */
const TRAILING_BREAK_CLASS = 'ProseMirror-trailingBreak';

const BLOCK_TAGS = new Set([
  'P',
  'DIV',
  'PRE',
  'LI',
  'UL',
  'OL',
  'BLOCKQUOTE',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
]);

/** Paragraph breaks are compared as \n and non-breaking spaces as spaces. */
export function normalise(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\xA0/g, ' ');
}

/** The first element matching one of `selectors` (in order) that `accept`s. */
export function queryFirst(
  root: ParentNode,
  selectors: readonly string[],
  accept: (el: HTMLElement) => boolean = () => true,
): HTMLElement | null {
  for (const selector of selectors) {
    for (const found of Array.from(
      root.querySelectorAll<HTMLElement>(selector),
    )) {
      if (accept(found)) return found;
    }
  }
  return null;
}

/** The element an event target is, or the element a text node is in. */
export function elementOf(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target;
  if (target instanceof Node) return target.parentElement;
  return null;
}

/** The outermost element matching `selector` that contains `el`. */
export function outermost(el: Element, selector: string): HTMLElement | null {
  let found = el.closest<HTMLElement>(selector);
  while (found) {
    const outer = found.parentElement?.closest<HTMLElement>(selector);
    if (!outer) return found;
    found = outer;
  }
  return null;
}

/** Every match of `selector` that is not inside another match. */
export function outermostMatches(
  within: ParentNode,
  selector: string,
): HTMLElement[] {
  return Array.from(within.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => !el.parentElement?.closest(selector),
  );
}

function isBlock(node: Node): node is HTMLElement {
  return node instanceof HTMLElement && BLOCK_TAGS.has(node.tagName);
}

function hasBlockChild(el: HTMLElement): boolean {
  return Array.from(el.childNodes).some(isBlock);
}

/**
 * A break at the very end of its block shows no extra line (browsers draw
 * none): ProseMirror marks it with a class, Quill writes an empty line as
 * <p><br></p>.
 */
function endsBlock(br: HTMLBRElement): boolean {
  let node: Node | null = br;
  while (node !== null && !isBlock(node)) {
    if (node.nextSibling !== null) return false;
    node = node.parentNode;
  }
  return true;
}

function inlineText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue ?? '';
  if (node instanceof HTMLBRElement) {
    return node.classList.contains(TRAILING_BREAK_CLASS) || endsBlock(node)
      ? ''
      : '\n';
  }
  return Array.from(node.childNodes).map(inlineText).join('');
}

/** One entry per leaf block; blank paragraphs become empty lines. */
export function blockLines(root: HTMLElement): string[] {
  const lines: string[] = [];
  let inline: string | null = null;
  for (const child of Array.from(root.childNodes)) {
    if (isBlock(child)) {
      if (inline !== null) {
        lines.push(inline);
        inline = null;
      }
      if (hasBlockChild(child)) lines.push(...blockLines(child));
      else lines.push(inlineText(child));
    } else {
      inline = (inline ?? '') + inlineText(child);
    }
  }
  if (inline !== null) lines.push(inline);
  return lines;
}

/** A card editor's text: paragraphs separated by blank lines. */
export function cardText(editor: HTMLElement): string {
  // Blank paragraphs (and layout whitespace between blocks) carry nothing
  // to check; each paragraph is its own block of text.
  return normalise(
    blockLines(editor)
      .filter((line) => line.trim() !== '')
      .join('\n\n'),
  );
}

/** Lets the editor's mutation handling and the page's re-render complete. */
export function settle(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** How a composer finds its parts; re-run on every call. */
export interface ComposerParts {
  readonly kind: ComposerKind;
  readonly resolveEditor: () => HTMLElement | null;
  readonly resolveSendButton: () => HTMLElement | null;
  /** True for a send button in its "stop generating" state (refused). */
  readonly isStopButton: (button: HTMLElement) => boolean;
  /**
   * The site's own Stop button, for composers whose Send button is replaced
   * by it while a reply is written (Gemini): no Send button and a Stop
   * button means the site is still answering, not that the page changed.
   */
  readonly resolveStopButton?: () => HTMLElement | null;
}

function sendWith(parts: ComposerParts): void {
  const button = parts.resolveSendButton();
  if (!button) {
    throw new AdapterError(
      parts.resolveStopButton?.() ? 'send-button-stop' : 'send-button-missing',
    );
  }
  const disabled =
    (button instanceof HTMLButtonElement && button.disabled) ||
    button.getAttribute('aria-disabled') === 'true';
  if (disabled) throw new AdapterError('send-button-disabled');
  if (parts.isStopButton(button)) throw new AdapterError('send-button-stop');
  button.click();
}

/**
 * A composer backed by a ProseMirror editor (ChatGPT, claude.ai). The parts
 * are looked up on every call, so a re-rendered editor is found again or
 * reported missing, never guessed.
 */
export function proseMirrorComposer(
  doc: Document,
  parts: ComposerParts,
): Composer {
  const editorOrThrow = (): HTMLElement => {
    const editor = parts.resolveEditor();
    if (!editor?.isConnected) throw new AdapterError('editor-missing');
    return editor;
  };

  const readPrompt = (): string =>
    normalise(blockLines(editorOrThrow()).join('\n'));

  return {
    kind: parts.kind,
    getEditor: parts.resolveEditor,
    readPrompt,

    async writePrompt(text) {
      const editor = editorOrThrow();
      const target = normalise(text);

      // Select the whole editor, then replace it through the browser's native
      // editing command. The editor observes the resulting input events and
      // DOM changes and updates its own state, which is what the site sends.
      // Each \n becomes a paragraph break, so line breaks are preserved.
      editor.focus();
      const selection = doc.getSelection();
      if (!selection) throw new AdapterError('write-mismatch');
      const range = doc.createRange();
      range.selectNodeContents(editor);
      selection.removeAllRanges();
      selection.addRange(range);

      const applied =
        target === ''
          ? doc.execCommand('delete')
          : doc.execCommand('insertText', false, target);
      if (!applied) throw new AdapterError('write-mismatch');

      await settle();
      if (readPrompt() !== target) throw new AdapterError('write-mismatch');
    },

    getSendButton: parts.resolveSendButton,

    triggerSend() {
      sendWith(parts);
    },
  };
}

/**
 * A composer backed by a Lexical editor (Gemini since 27 Dec 2026). Lexical
 * keeps its own model and puts its text back after the browser's editing
 * command (live probe: execCommand('insertText') returns true, then the DOM
 * reverts). Dispatched beforeinput events change what it shows but not the
 * prompt Gemini sends (live probe: the request did not carry the written
 * text); a paste changes both. So the whole editor is selected and the text
 * goes in as one paste of plain text; the result is read back exactly, else
 * the write fails (the send is blocked). The read-back sees the editor only;
 * the request net checks what is actually sent.
 */
export function lexicalComposer(doc: Document, parts: ComposerParts): Composer {
  const editorOrThrow = (): HTMLElement => {
    const editor = parts.resolveEditor();
    if (!editor?.isConnected) throw new AdapterError('editor-missing');
    return editor;
  };

  const readPrompt = (): string =>
    normalise(blockLines(editorOrThrow()).join('\n'));

  const input = (editor: HTMLElement, inputType: string, data?: string) => {
    editor.dispatchEvent(
      new InputEvent('beforeinput', {
        inputType,
        ...(data === undefined ? {} : { data }),
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
  };

  const paste = (editor: HTMLElement, text: string) => {
    const view = doc.defaultView;
    if (!view) throw new AdapterError('write-mismatch');
    const data = new view.DataTransfer();
    data.setData('text/plain', text);
    editor.dispatchEvent(
      new view.ClipboardEvent('paste', {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
  };

  return {
    kind: parts.kind,
    getEditor: parts.resolveEditor,
    readPrompt,

    async writePrompt(text) {
      const editor = editorOrThrow();
      const target = normalise(text);
      editor.focus();
      const selection = doc.getSelection();
      if (!selection) throw new AdapterError('write-mismatch');
      const range = doc.createRange();
      range.selectNodeContents(editor);
      selection.removeAllRanges();
      selection.addRange(range);
      // Lexical takes the selection over on selectionchange (a task).
      await settle();

      if (target === '') {
        input(editor, 'deleteContentBackward');
      } else {
        paste(editor, target);
      }

      await settle();
      if (readPrompt() !== target) throw new AdapterError('write-mismatch');
    },

    getSendButton: parts.resolveSendButton,

    triggerSend() {
      sendWith(parts);
    },
  };
}

/**
 * A composer backed by a <textarea> (claude.ai's edit box). The value is
 * replaced through the browser's own editing command, so the page's input
 * handling (React's value tracking) sees a user edit, then read back.
 */
export function textareaComposer(
  doc: Document,
  parts: ComposerParts,
): Composer {
  const areaOrThrow = (): HTMLTextAreaElement => {
    const editor = parts.resolveEditor();
    if (!(editor instanceof HTMLTextAreaElement) || !editor.isConnected) {
      throw new AdapterError('editor-missing');
    }
    return editor;
  };

  const readPrompt = (): string => normalise(areaOrThrow().value);

  return {
    kind: parts.kind,
    getEditor: parts.resolveEditor,
    readPrompt,

    async writePrompt(text) {
      const area = areaOrThrow();
      const target = normalise(text);
      area.focus();
      area.select();
      const applied =
        target === ''
          ? doc.execCommand('delete')
          : doc.execCommand('insertText', false, target);
      if (!applied) throw new AdapterError('write-mismatch');
      await settle();
      if (readPrompt() !== target) throw new AdapterError('write-mismatch');
    },

    getSendButton: parts.resolveSendButton,

    triggerSend() {
      sendWith(parts);
    },
  };
}
