import {
  deflateRawSync,
  deflateSync,
  inflateRawSync,
  inflateSync,
} from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  contentStreamText,
  extractText,
  kindOf,
  MAX_TEXT_CHARS,
  wordXmlText,
  type Inflate,
} from '@/src/core/files/extract.ts';

const inflate: Inflate = {
  raw: (bytes) => Promise.resolve(new Uint8Array(inflateRawSync(bytes))),
  zlib: (bytes) => Promise.resolve(new Uint8Array(inflateSync(bytes))),
};
const enc = new TextEncoder();
const facts = (name: string, bytes: Uint8Array, type = '') => ({
  name,
  type,
  size: bytes.length,
});

/** A zip file with the given entries (deflated, or stored). */
function zip(entries: Record<string, string>, store = false): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name);
    const raw = Buffer.from(text);
    const data = store ? raw : deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(store ? 0 : 8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

/** A PDF with one content stream (compressed or not). */
function pdf(
  content: string,
  options: { flate?: boolean; extra?: string } = {},
): Uint8Array {
  const data =
    options.flate === true
      ? deflateSync(Buffer.from(content, 'latin1'))
      : Buffer.from(content, 'latin1');
  return new Uint8Array(
    Buffer.concat([
      Buffer.from(
        `%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n4 0 obj\n<< /Length ${data.length.toString()}${options.flate === true ? ' /Filter /FlateDecode' : ''} >>\nstream\n`,
        'latin1',
      ),
      data,
      Buffer.from(
        `\nendstream\nendobj\n${options.extra ?? ''}trailer\n<< /Root 1 0 R >>\n%%EOF\n`,
        'latin1',
      ),
    ]),
  );
}

const LETTER =
  'Dear Dana Whitfield, please write to dana.whitfield@example.com about the flat.';

describe('kindOf', () => {
  it('reads the kind from the extension, then the MIME type', () => {
    expect(kindOf({ name: 'a.CSV', type: '', size: 1 })).toBe('text');
    expect(kindOf({ name: 'notes', type: 'text/plain', size: 1 })).toBe('text');
    expect(kindOf({ name: 'cv.docx', type: '', size: 1 })).toBe('docx');
    expect(kindOf({ name: 'scan', type: 'application/pdf', size: 1 })).toBe(
      'pdf',
    );
    expect(kindOf({ name: 'photo.JPG', type: '', size: 1 })).toBe('image');
    expect(kindOf({ name: 'x', type: 'image/png', size: 1 })).toBe('image');
    expect(kindOf({ name: 'deck.pptx', type: '', size: 1 })).toBe('other');
  });
});

describe('extractText', () => {
  it('reads plain-text files as UTF-8', async () => {
    const bytes = enc.encode(LETTER);
    expect(
      await extractText(facts('notes.txt', bytes), bytes, inflate),
    ).toEqual({
      kind: 'text',
      text: LETTER,
      truncated: false,
    });
  });

  it('does not check bytes that are not UTF-8 text', async () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0x00, 0xd8]);
    expect(await extractText(facts('x.csv', bytes), bytes, inflate)).toEqual({
      kind: 'unchecked',
      reason: 'unreadable',
    });
  });

  it('cuts text past the limit and says so', async () => {
    const bytes = enc.encode('a'.repeat(MAX_TEXT_CHARS + 5));
    const out = await extractText(facts('big.txt', bytes), bytes, inflate);
    expect(
      out.kind === 'text' &&
        out.truncated &&
        out.text.length === MAX_TEXT_CHARS,
    ).toBe(true);
  });

  it('reports images, other types and files too large to read', async () => {
    const bytes = new Uint8Array(8);
    expect(await extractText(facts('p.png', bytes), bytes, inflate)).toEqual({
      kind: 'unchecked',
      reason: 'image',
    });
    expect(await extractText(facts('d.pptx', bytes), bytes, inflate)).toEqual({
      kind: 'unchecked',
      reason: 'type',
    });
    expect(
      await extractText(
        { name: 'huge.txt', type: '', size: 30 * 1024 * 1024 },
        bytes,
        inflate,
      ),
    ).toEqual({ kind: 'unchecked', reason: 'too-large' });
  });

  it('reads a DOCX document, its headers and comments (deflated or stored)', async () => {
    const xml = `<w:document><w:body><w:p><w:r><w:t>Dear Dana Whitfield,</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">write to </w:t></w:r><w:r><w:t>dana.whitfield@example.com &amp; call</w:t></w:r><w:r><w:tab/><w:t>07400 123456</w:t></w:r></w:p></w:body></w:document>`;
    for (const store of [false, true]) {
      const bytes = zip(
        {
          '[Content_Types].xml': '<Types/>',
          'word/document.xml': xml,
          'word/header1.xml':
            '<w:hdr><w:p><w:r><w:t>Orla Fenwick</w:t></w:r></w:p></w:hdr>',
          'word/media/image1.png': 'binary',
        },
        store,
      );
      const out = await extractText(
        facts('letter.docx', bytes),
        bytes,
        inflate,
      );
      expect(out).toEqual({
        kind: 'text',
        text: 'Dear Dana Whitfield,\nwrite to dana.whitfield@example.com & call\t07400 123456\n\nOrla Fenwick\n',
        truncated: false,
      });
    }
  });

  it('does not read a DOCX without its document part, or a broken zip', async () => {
    const bytes = zip({ 'word/styles.xml': '<w:styles/>' });
    expect(await extractText(facts('a.docx', bytes), bytes, inflate)).toEqual({
      kind: 'unchecked',
      reason: 'unreadable',
    });
    const broken = enc.encode('PK not really a zip');
    expect(await extractText(facts('b.docx', broken), broken, inflate)).toEqual(
      { kind: 'unchecked', reason: 'unreadable' },
    );
  });

  it('reads the text layer of a PDF, compressed or not', async () => {
    const content = `BT /F1 12 Tf 72 720 Td (${LETTER.replace('(', '\\(')}) Tj ET`;
    for (const flate of [false, true]) {
      const bytes = pdf(content, { flate });
      const out = await extractText(facts('letter.pdf', bytes), bytes, inflate);
      expect(out).toEqual({ kind: 'text', text: LETTER, truncated: false });
    }
  });

  it('calls a PDF without a text layer scanned, and an encrypted one unreadable', async () => {
    const scanned = pdf('q 612 0 0 792 0 0 cm /Im1 Do Q');
    expect(
      await extractText(facts('scan.pdf', scanned), scanned, inflate),
    ).toEqual({ kind: 'unchecked', reason: 'no-text' });
    const locked = pdf(`BT (${LETTER}) Tj ET`, {
      extra: '5 0 obj\n<< /Encrypt 6 0 R >>\nendobj\n',
    });
    expect(
      await extractText(facts('locked.pdf', locked), locked, inflate),
    ).toEqual({ kind: 'unchecked', reason: 'unreadable' });
  });
});

describe('contentStreamText', () => {
  it('joins TJ pieces, spaces wide gaps, undoes escapes and reads hex strings', () => {
    expect(
      contentStreamText(
        'BT [(Da)-20(na)-400(Whit)10(field)] TJ T* (a\\(b\\) \\101) Tj <4869> Tj ET',
      ),
    ).toBe('Dana Whitfield\na(b) AHi');
  });
});

describe('wordXmlText', () => {
  it('keeps text runs, tabs and paragraph breaks, and decodes entities', () => {
    expect(
      wordXmlText(
        '<w:p><w:r><w:t>a &lt;b&gt; &#x41;&#66;</w:t><w:br/><w:t>c</w:t></w:r></w:p>',
      ),
    ).toBe('a <b> AB\nc\n');
  });
});
