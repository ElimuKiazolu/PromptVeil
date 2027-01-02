/**
 * Text of a file the user adds to a chat (upload guard, 1.0.2), read on
 * the device so the detector can say what the file holds. PromptVeil never
 * changes a file; this only reads.
 *
 * Read: plain-text types (TXT, CSV, TSV, MD, JSON, XML, HTML, YAML, LOG,
 * EML), DOCX (the document, headers, footers, footnotes and comments) and
 * PDFs with a text layer (the strings of their content streams). Images,
 * scanned PDFs (no text layer), encrypted PDFs, other types and files over
 * MAX_FILE_BYTES are reported as not checked, with the reason. Text past
 * MAX_TEXT_CHARS is not checked (the result says so).
 *
 * Decompression is passed in (the platform's DecompressionStream in the
 * browser), so this stays free of browser APIs.
 */

/** Files larger than this are not read. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Text past this many characters is not checked. */
export const MAX_TEXT_CHARS = 200_000;

export interface FileFacts {
  readonly name: string;
  /** The MIME type the browser reports ('' when unknown). */
  readonly type: string;
  readonly size: number;
}

export type FileKind = 'text' | 'docx' | 'pdf' | 'image' | 'other';

export interface Inflate {
  /** Raw DEFLATE (zip entries). */
  raw(bytes: Uint8Array): Promise<Uint8Array>;
  /** zlib-wrapped DEFLATE (PDF FlateDecode). */
  zlib(bytes: Uint8Array): Promise<Uint8Array>;
}

export type Unchecked =
  'image' | 'no-text' | 'type' | 'too-large' | 'unreadable';

export type Extracted =
  | {
      readonly kind: 'text';
      readonly text: string;
      readonly truncated: boolean;
    }
  | { readonly kind: 'unchecked'; readonly reason: Unchecked };

const TEXT_EXTENSIONS = new Set([
  'txt',
  'text',
  'csv',
  'tsv',
  'md',
  'markdown',
  'json',
  'jsonl',
  'xml',
  'html',
  'htm',
  'yaml',
  'yml',
  'log',
  'eml',
  'ini',
  'rtf',
]);
const IMAGE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'heic',
  'heif',
  'tif',
  'tiff',
  'svg',
  'avif',
]);

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
};

/** What kind of file this is, by its extension, then its MIME type. */
export function kindOf(file: FileFacts): FileKind {
  const extension = extensionOf(file.name);
  const type = file.type.toLowerCase();
  if (extension === 'docx') return 'docx';
  if (extension === 'pdf' || type === 'application/pdf') return 'pdf';
  if (IMAGE_EXTENSIONS.has(extension) || type.startsWith('image/')) {
    return 'image';
  }
  if (
    TEXT_EXTENSIONS.has(extension) ||
    type.startsWith('text/') ||
    type === 'application/json'
  ) {
    return 'text';
  }
  if (
    type ===
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return 'docx';
  }
  return 'other';
}

const limited = (text: string): Extracted => ({
  kind: 'text',
  text: text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS) : text,
  truncated: text.length > MAX_TEXT_CHARS,
});

const unchecked = (reason: Unchecked): Extracted => ({
  kind: 'unchecked',
  reason,
});

/** UTF-8 text (a leading BOM dropped), or null when the bytes are not. */
function utf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
      bytes,
    );
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

/** The file's text, or why it was not checked. */
export async function extractText(
  file: FileFacts,
  bytes: Uint8Array,
  inflate: Inflate,
): Promise<Extracted> {
  const kind = kindOf(file);
  if (kind === 'image') return unchecked('image');
  if (kind === 'other') return unchecked('type');
  if (file.size > MAX_FILE_BYTES || bytes.length > MAX_FILE_BYTES) {
    return unchecked('too-large');
  }
  if (kind === 'text') {
    const text = utf8(bytes);
    return text === null ? unchecked('unreadable') : limited(text);
  }
  if (kind === 'docx') {
    const text = await docxText(bytes, inflate);
    return text === null ? unchecked('unreadable') : limited(text);
  }
  const text = await pdfText(bytes, inflate);
  if (text === 'encrypted') return unchecked('unreadable');
  return text === null ? unchecked('no-text') : limited(text.text);
}

// ---------------------------------------------------------------- DOCX

interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly localOffset: number;
}

const u16 = (b: Uint8Array, at: number): number =>
  (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
const u32 = (b: Uint8Array, at: number): number =>
  (u16(b, at) | (u16(b, at + 2) << 16)) >>> 0;

/** The central directory of a zip file, or null when it has none. */
function zipEntries(bytes: Uint8Array): ZipEntry[] | null {
  const from = Math.max(0, bytes.length - 22 - 65_535);
  let end = -1;
  for (let at = bytes.length - 22; at >= from; at -= 1) {
    if (u32(bytes, at) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) return null;
  const count = u16(bytes, end + 10);
  let at = u32(bytes, end + 16);
  const entries: ZipEntry[] = [];
  const decoder = new TextDecoder('utf-8');
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > bytes.length || u32(bytes, at) !== 0x02014b50) return null;
    const nameLength = u16(bytes, at + 28);
    const extraLength = u16(bytes, at + 30);
    const commentLength = u16(bytes, at + 32);
    entries.push({
      method: u16(bytes, at + 10),
      compressedSize: u32(bytes, at + 20),
      localOffset: u32(bytes, at + 42),
      name: decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function zipData(
  bytes: Uint8Array,
  entry: ZipEntry,
  inflate: Inflate,
): Promise<Uint8Array | null> {
  const at = entry.localOffset;
  if (at + 30 > bytes.length || u32(bytes, at) !== 0x04034b50) return null;
  const start = at + 30 + u16(bytes, at + 26) + u16(bytes, at + 28);
  const data = bytes.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return data;
  if (entry.method === 8) return inflate.raw(data);
  return null;
}

const DOCX_PARTS =
  /^word\/(?:document|footnotes|endnotes|comments|header\d*|footer\d*)\.xml$/u;

const XML_NAMED = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
]);

function xmlEntities(text: string): string {
  return text.replace(
    /&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/giu,
    (
      _,
      hex: string | undefined,
      dec: string | undefined,
      name: string | undefined,
    ) => {
      if (hex !== undefined) return String.fromCodePoint(parseInt(hex, 16));
      if (dec !== undefined) return String.fromCodePoint(parseInt(dec, 10));
      return XML_NAMED.get((name ?? '').toLowerCase()) ?? '';
    },
  );
}

/** The text runs of a WordprocessingML part, a line per paragraph. */
export function wordXmlText(xml: string): string {
  let out = '';
  for (const match of xml.matchAll(
    /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>|<\/w:p>/gu,
  )) {
    if (match[1] !== undefined) out += match[1];
    else out += match[0] === '<w:tab/>' ? '\t' : '\n';
  }
  return xmlEntities(out);
}

async function docxText(
  bytes: Uint8Array,
  inflate: Inflate,
): Promise<string | null> {
  const entries = zipEntries(bytes);
  if (entries === null) return null;
  const parts = entries
    .filter((entry) => DOCX_PARTS.test(entry.name))
    .sort((a, b) =>
      a.name === 'word/document.xml'
        ? -1
        : b.name === 'word/document.xml'
          ? 1
          : 0,
    );
  if (!parts.some((entry) => entry.name === 'word/document.xml')) return null;
  const texts: string[] = [];
  for (const entry of parts) {
    let data: Uint8Array | null;
    try {
      data = await zipData(bytes, entry, inflate);
    } catch (error) {
      if (error instanceof TypeError) return null;
      throw error;
    }
    if (data === null) return null;
    const xml = utf8(data);
    if (xml === null) return null;
    texts.push(wordXmlText(xml));
  }
  return texts.join('\n');
}

// ----------------------------------------------------------------- PDF

const latin1 = (bytes: Uint8Array): string => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return out;
};

/** A PDF literal string's bytes as text (escapes undone). */
function pdfLiteral(body: string): string {
  return body.replace(
    /\\(?:([0-7]{1,3})|(\r\n|\n|\r)|(.))/gsu,
    (
      _,
      octal: string | undefined,
      newline: string | undefined,
      other: string | undefined,
    ) => {
      if (octal !== undefined)
        return String.fromCharCode(parseInt(octal, 8) & 0xff);
      if (newline !== undefined) return '';
      const map: Record<string, string> = {
        n: '\n',
        r: '\r',
        t: '\t',
        b: '\b',
        f: '\f',
      };
      return map[other ?? ''] ?? other ?? '';
    },
  );
}

/** A PDF hex string as text (one byte per character). */
function pdfHex(body: string): string {
  const hex = body.replace(/\s+/gu, '');
  let out = '';
  for (let i = 0; i < hex.length; i += 2) {
    out += String.fromCharCode(
      parseInt(hex.slice(i, i + 2).padEnd(2, '0'), 16),
    );
  }
  return out;
}

/** The text shown by a content stream's text operators. */
export function contentStreamText(stream: string): string {
  const out: string[] = [];
  const token =
    /\((?:\\.|[^\\)])*\)|<[0-9a-fA-F\s]*>|\[|\]|-?\d*\.?\d+|T\*|\b(?:Td|TD|ET|BT|Tj|TJ)\b|'|"/gsu;
  let inArray = false;
  let line = '';
  for (const match of stream.matchAll(token)) {
    const t = match[0];
    if (t.startsWith('(')) line += pdfLiteral(t.slice(1, -1));
    else if (t.startsWith('<')) line += pdfHex(t.slice(1, -1));
    else if (t === '[') inArray = true;
    else if (t === ']') inArray = false;
    else if (/^-?\d*\.?\d+$/u.test(t)) {
      if (inArray && Number(t) <= -200) line += ' ';
    } else if (
      t === 'T*' ||
      t === 'Td' ||
      t === 'TD' ||
      t === 'ET' ||
      t === "'" ||
      t === '"'
    ) {
      if (line !== '') out.push(line);
      line = '';
    }
  }
  if (line !== '') out.push(line);
  return out.join('\n');
}

/** Readable enough to be text: letters, and little else unprintable. */
function readable(text: string): boolean {
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  const odd = (text.match(/[^\p{L}\p{N}\p{P}\p{Zs}\p{S}\n\t]/gu) ?? []).length;
  return letters >= 20 && odd <= letters / 10;
}

/** A PDF's page text; null without a readable text layer. */
type PdfText = { readonly text: string } | null | 'encrypted';

async function pdfText(bytes: Uint8Array, inflate: Inflate): Promise<PdfText> {
  const source = latin1(bytes);
  if (!source.startsWith('%PDF-')) return null;
  if (/\/Encrypt\b/u.test(source)) return 'encrypted';
  const texts: string[] = [];
  const start = /stream\r?\n/gu;
  let match: RegExpExecArray | null;
  let previousEnd = 0;
  while ((match = start.exec(source)) !== null) {
    const dataStart = match.index + match[0].length;
    const end = source.indexOf('endstream', dataStart);
    if (end < 0) break;
    const dictionary = source.slice(
      Math.max(previousEnd, source.lastIndexOf('obj', match.index)),
      match.index,
    );
    previousEnd = end;
    start.lastIndex = end + 'endstream'.length;
    // Images, fonts and object streams hold no page text.
    if (
      /\/Subtype\s*\/Image|\/Type\s*\/(?:XObject|ObjStm|XRef)|\/Length1|\/FontFile/u.test(
        dictionary,
      )
    ) {
      continue;
    }
    let data = bytes.subarray(dataStart, end);
    if (/\/FlateDecode\b/u.test(dictionary)) {
      try {
        data = await inflate.zlib(data);
      } catch (error) {
        if (error instanceof TypeError) continue;
        throw error;
      }
    } else if (/\/Filter\b/u.test(dictionary)) {
      continue;
    }
    const text = contentStreamText(latin1(data));
    if (text !== '') texts.push(text);
    if (texts.join('\n').length > MAX_TEXT_CHARS) break;
  }
  const text = texts.join('\n');
  return readable(text) ? { text } : null;
}
