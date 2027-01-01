/**
 * Leak test on live sites (P13): searches a HAR file exported from Chrome
 * DevTools (Network panel, "Export HAR") for the fictional values typed
 * during the session. Only what the browser sent is read: each request's
 * URL (also %-decoded), its body (postData.text) and the WebSocket frames
 * it sent (Chrome's _webSocketMessages of type "send"). Headers, cookies
 * and responses are never read, and nothing from the file is written.
 *
 * A value counts as found in any spacing, case or punctuation, with HTML
 * and backslash escapes undone (the e2e audit's rule). The report names
 * values by their line number in the values file and requests by host and
 * path only.
 *
 * Usage:
 *   node scripts/scan-har.ts --har <file.har> --values <values.txt>
 * values.txt: one typed value per line (blank lines and # comments skipped).
 * Exit code 0 when no value is found, 1 otherwise.
 */
import { readFileSync } from 'node:fs';
import { carries } from '../tests/e2e/checks/common.ts';
import { argument } from './ner-eval.ts';

interface HarEntry {
  request?: {
    method?: string;
    url?: string;
    postData?: { text?: string };
  };
  _webSocketMessages?: { type?: string; data?: string }[];
}

const harPath = argument('--har', '');
const valuesPath = argument('--values', '');
if (harPath === '' || valuesPath === '') {
  throw new Error('usage: --har <file.har> --values <values.txt>');
}

const values = readFileSync(valuesPath, 'utf8')
  .split(/\r?\n/)
  .map((line, i) => ({ line: i + 1, value: line.trim() }))
  .filter(({ value }) => value !== '' && !value.startsWith('#'));
const har = JSON.parse(readFileSync(harPath, 'utf8')) as {
  log?: { entries?: HarEntry[] };
};
const entries = har.log?.entries ?? [];

const decoded = (url: string): string => {
  try {
    return decodeURIComponent(url);
  } catch (error) {
    if (error instanceof URIError) return url;
    throw error;
  }
};

let requests = 0;
let frames = 0;
const found: string[] = [];
for (const entry of entries) {
  const url = entry.request?.url ?? '';
  let where = '(unparsable url)';
  try {
    const parsed = new URL(url);
    where = `${entry.request?.method ?? '?'} ${parsed.host}${parsed.pathname}`;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  const sent: string[] = [
    `${url} ${decoded(url)} ${entry.request?.postData?.text ?? ''}`,
  ];
  requests += 1;
  for (const message of entry._webSocketMessages ?? []) {
    if (message.type !== 'send') continue;
    frames += 1;
    sent.push(message.data ?? '');
  }
  for (const text of sent) {
    for (const { line, value } of values) {
      if (carries(text, value))
        found.push(`value on line ${line.toString()} in ${where}`);
    }
  }
}

console.log(
  `${requests.toString()} requests and ${frames.toString()} sent WebSocket frames searched for ${values.length.toString()} values: ${found.length.toString()} found`,
);
for (const line of found) console.log(`  ${line}`);
process.exitCode = found.length === 0 ? 0 : 1;
