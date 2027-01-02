/**
 * What the upload guard's warning says about the files the user added
 * (1.0.2): per file, the kinds of personal data the detector found in it
 * (and in its name), or why PromptVeil did not check it. Counts and fixed
 * words only: never a value, and never the file's name (a name can be a
 * value itself).
 */
import { itemList, type NoticeItem } from '../notice/text.ts';
import type { FileKind, Unchecked } from './extract.ts';

export interface CheckedFile {
  readonly kind: FileKind;
  readonly size: number;
  /** What was found in the file's text; null when it was not checked. */
  readonly found: readonly NoticeItem[] | null;
  /** Why it was not checked (when `found` is null). */
  readonly unchecked?: Unchecked;
  /** Text past the limit was not checked. */
  readonly truncated?: boolean;
  /** What was found in the file's name. */
  readonly inName: readonly NoticeItem[];
}

export interface WarningText {
  readonly title: string;
  /** One line per file, in the order added. */
  readonly lines: readonly string[];
  readonly note: string;
  /** Null when a file is too large to let through (Remove only). */
  readonly upload: string | null;
  readonly remove: string;
}

const KIND_WORDS: Readonly<Record<FileKind, string>> = {
  text: 'Text file',
  docx: 'Word document',
  pdf: 'PDF',
  image: 'Image',
  other: 'File',
};

const UNCHECKED_WORDS: Readonly<Record<Unchecked, string>> = {
  image: "PromptVeil doesn't check images.",
  'no-text':
    "PromptVeil can't read text in this PDF (it may be a scan), so it doesn't check it.",
  type: "PromptVeil doesn't check this file type.",
  'too-large': 'This file is too large for PromptVeil to check or let through.',
  unreadable: "PromptVeil couldn't read this file.",
};

/** "1.2 MB", "640 KB", "512 bytes". */
export function sizeWords(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) return `${Math.round(bytes / 1024).toString()} KB`;
  return `${bytes.toString()} bytes`;
}

const total = (items: readonly NoticeItem[]): number =>
  items.reduce((sum, item) => sum + item.count, 0);

/** The line for one file. */
export function fileLine(file: CheckedFile): string {
  const head = `${KIND_WORDS[file.kind]}, ${sizeWords(file.size)}: `;
  const inName =
    total(file.inName) > 0
      ? ` Its name contains ${itemList(file.inName)}.`
      : '';
  if (file.found === null) {
    return `${head}${UNCHECKED_WORDS[file.unchecked ?? 'type']}${inName}`;
  }
  const found =
    total(file.found) > 0
      ? `This file contains ${itemList(file.found)}.`
      : 'PromptVeil found no personal data in this file.';
  const rest =
    file.truncated === true ? ' Only its first part was checked.' : '';
  return `${head}${found}${rest}${inName}`;
}

/**
 * Whether a file needs the user's choice: anything found in it or its
 * name, or not all of it checked. A file checked in full with nothing
 * found goes without a warning.
 */
export function needsWarning(file: CheckedFile): boolean {
  return (
    file.found === null ||
    file.truncated === true ||
    total(file.found) > 0 ||
    total(file.inName) > 0
  );
}

export function warningText(
  files: readonly CheckedFile[],
  uploadable = true,
): WarningText {
  const many = files.length > 1;
  const anyFound = files.some(
    (file) =>
      (file.found !== null && total(file.found) > 0) || total(file.inName) > 0,
  );
  return {
    title: anyFound
      ? many
        ? 'These files contain personal data'
        : 'This file contains personal data'
      : many
        ? 'Check these files before they are uploaded'
        : 'Check this file before it is uploaded',
    lines: files.map(fileLine),
    note: "PromptVeil can't replace data inside files: the AI receives them as they are.",
    upload: uploadable ? 'Upload anyway' : null,
    remove: many ? 'Remove files' : 'Remove file',
  };
}
