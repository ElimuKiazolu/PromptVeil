/**
 * Discovery (development only): how a live site uploads a file, so the
 * upload guard can pin its endpoints. On the dedicated profile with the
 * devlogs build, a new chat gets fictional files attached through the
 * page's own file input (nothing is sent as a message), and every request
 * the pages made meanwhile is summarised by structure only: method, host,
 * path with IDs replaced, transport, body size and kind (empty, JSON with
 * its top-level key names, form, text, binary), plus the extension's net
 * log lines. No body text, header or value is written.
 *
 *   node tests/live/capture-upload.ts [--site chatgpt] [--set basic|names]
 *     [--no-reload]
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchLive, sleep } from './browser.ts';
import { readConfig } from './config.ts';
import { bodyKeys } from './lib/audit.ts';
import { Budget } from './lib/budget.ts';
import type { CapturedRequest, SiteId } from './lib/types.ts';
import { SiteDriver } from './sites.ts';

const flag = (name: string): string | null => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? null : (process.argv[at + 1] ?? null);
};
const site = (flag('site') ?? 'chatgpt') as SiteId;

/** A one-page PDF with a text layer (fictional text), valid offsets. */
function textPdf(text: string): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  objects[3] = `<< /Length ${stream.length.toString()} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${(i + 1).toString()} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${(objects.length + 1).toString()}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    out += `${offset.toString().padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${(objects.length + 1).toString()} /Root 1 0 R >>\nstartxref\n${xref.toString()}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** A 1×1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const dir = mkdtempSync(join(tmpdir(), 'pv-upload-'));
/** A PDF padded with a binary stream to `bytes` (a scanned-size file). */
function largePdf(bytes: number): Buffer {
  const head = textPdf('Quarterly figures');
  const pad = Buffer.alloc(Math.max(0, bytes - head.length));
  for (let i = 0; i < pad.length; i += 1) pad[i] = (i * 131 + 7) % 256;
  return Buffer.concat([head, Buffer.from('%binary\n'), pad]);
}

const SETS: Readonly<Record<string, { name: string; bytes: Buffer }[]>> = {
  basic: [
    {
      name: 'notes.txt',
      bytes: Buffer.from(
        'Meeting notes. Contact Dana Whitfield at dana.whitfield@example.com.\n',
      ),
    },
    {
      name: 'letter.pdf',
      bytes: textPdf('Contact Dana Whitfield at dana.whitfield@example.com'),
    },
    { name: 'pixel.png', bytes: PNG },
  ],
  // A file name holding a (fictional) person's name, and a large PDF.
  names: [
    { name: 'Dana Whitfield CV.pdf', bytes: textPdf('Curriculum vitae') },
    { name: 'scan-large.pdf', bytes: largePdf(6_500_000) },
  ],
};
const FILES = SETS[flag('set') ?? 'basic'] ?? [];

const pathShape = (url: string): string => {
  if (!URL.canParse(url)) return '(unparsable)';
  const parsed = new URL(url);
  const path = parsed.pathname
    .split('/')
    .map((part) =>
      /^[0-9a-f-]{16,}$/iu.test(part) ||
      /\d{4,}/u.test(part) ||
      part.length > 40
        ? ':id'
        : part,
    )
    .join('/');
  const query = [...parsed.searchParams.keys()].sort().join(',');
  return `${parsed.hostname}${path}${query === '' ? '' : `?${query}`}`;
};

function bodyShape(request: CapturedRequest): string {
  const { body } = request;
  if (body === '') return 'empty';
  if (body === '(body unavailable)') return 'unavailable (binary or stream)';
  const keys = bodyKeys(body);
  if (keys.length > 0)
    return `keys ${keys.join(',')} (${body.length.toString()} chars)`;
  const printable = body.replace(/[\x20-\x7e\s]/gu, '').length;
  return `${printable > body.length / 10 ? 'binary-like' : 'text'} (${body.length.toString()} chars)`;
}

const live = await launchLive();
const lines: string[] = [
  `# Upload capture, ${site} (${new Date().toISOString()})`,
  '',
];
try {
  if (!process.argv.includes('--no-reload')) await live.reloadExtension();
  const driver = await SiteDriver.open(live, site, new Budget(0));
  await driver.newChat();
  for (const file of FILES) {
    const path = join(dir, file.name);
    writeFileSync(path, file.bytes);
    const mark = live.requests.length;
    const logMark = live.log.mark();
    const input = await driver.page.$('input[type="file"]');
    if (input === null) {
      lines.push(`## ${file.name}`, '', 'no file input found on the page', '');
      continue;
    }
    await input.uploadFile(path);
    await sleep(20_000);
    lines.push(`## ${file.name} (${file.bytes.length.toString()} bytes)`, '');
    for (const request of live.requests.slice(mark)) {
      if (request.method === 'GET' && request.transport === 'http') continue;
      lines.push(
        `- ${request.transport} ${request.method} ${pathShape(request.url)}: ${bodyShape(request)}`,
      );
    }
    lines.push('', 'Net log:', '');
    for (const line of live.log.matching(/ net\.| upload| file/u, logMark)) {
      lines.push(
        `- ${line.source}: ${line.text.replace(/\[PromptVeil\]\s*/u, '').slice(0, 300)}`,
      );
    }
    const shown = await driver.page.evaluate(() =>
      /network issue|upload failed|failed to upload/iu.test(
        document.body.innerText,
      ),
    );
    lines.push('', `Page shows an upload error: ${shown ? 'yes' : 'no'}`, '');
  }
  await driver.close();
} finally {
  await live.close();
  rmSync(dir, { recursive: true, force: true });
}
const out = join(readConfig().reportsDir, 'upload-capture');
mkdirSync(out, { recursive: true });
const file = join(out, `${site}-${Date.now().toString()}.md`);
writeFileSync(file, lines.join('\n') + '\n');
console.info(lines.join('\n'));
console.info(`written: ${file}`);
