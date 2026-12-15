/**
 * Downloads the open data listed in opendata/sources.json into opendata/raw/
 * (not committed) and checks each file against its pinned SHA-256.
 * Development time only: the extension never downloads word lists.
 *
 *   npm run opendata:fetch               download and verify
 *   npm run opendata:fetch -- --update   download, then record the new
 *                                         checksums, sizes and dates
 *   … -- --only <source id>               only that source's files
 *
 * Wikidata files are query results: the count queries are in
 * opendata/queries/, and each "labelsOf" file is the labels query
 * (queries/labels.rq) for the name items of its count result; "qlever"
 * files are queries run on the QLever Wikidata mirror (same data, CC0), for
 * queries the Wikidata query service cannot finish. A source that
 * changes (GeoNames is updated daily, Wikidata continuously) fails the check
 * until refreshed with --update and reviewed.
 *
 * Files with a URL are streamed to disk and hashed on the way (the Google
 * Books Ngram shards are up to 0.7 GB each), never held in memory whole.
 */
import { createHash } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import {
  OPENDATA,
  RAW,
  readSources,
  writeSources,
  type SourceFile,
} from './sources.ts';

const USER_AGENT =
  'PromptVeil-wordlists/1.0 (development build script; no runtime use)';
const update = process.argv.includes('--update');
const onlyIndex = process.argv.indexOf('--only');
const only = onlyIndex === -1 ? null : (process.argv[onlyIndex + 1] ?? null);
const today = new Date().toISOString().slice(0, 10);

const sha256 = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

interface Hashed {
  readonly sha256: string;
  readonly bytes: number;
}

/** SHA-256 and size of a file on disk, read as a stream. */
async function hashFile(path: string): Promise<Hashed> {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    const data = chunk as Buffer;
    hash.update(data);
    bytes += data.length;
  }
  return { sha256: hash.digest('hex'), bytes };
}

/** Streams `url` into `target` (through a .part file), hashing it. */
async function downloadToFile(url: string, target: string): Promise<Hashed> {
  const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!response.ok || response.body === null) {
    throw new Error(`HTTP ${response.status.toString()} for ${url}`);
  }
  const hash = createHash('sha256');
  let bytes = 0;
  const tap = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk);
      bytes += chunk.length;
      done(null, chunk);
    },
  });
  const part = `${target}.part`;
  try {
    await pipeline(
      Readable.fromWeb(response.body as WebReadableStream<Uint8Array>),
      tap,
      createWriteStream(part),
    );
  } catch (error) {
    rmSync(part, { force: true });
    throw error;
  }
  renameSync(part, target);
  return { sha256: hash.digest('hex'), bytes };
}

async function withRetries<T>(
  what: string,
  task: () => Promise<T>,
): Promise<T> {
  let last: unknown = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      last = error;
      console.log(`retry ${attempt.toString()} ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    }
  }
  throw new Error(`${what} failed`, { cause: last });
}

async function download(
  url: string,
  post?: { headers: Record<string, string>; body: string },
): Promise<Buffer> {
  const response = await fetch(url, {
    method: post === undefined ? 'GET' : 'POST',
    headers: { 'User-Agent': USER_AGENT, ...post?.headers },
    ...(post === undefined ? {} : { body: post.body }),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status.toString()} for ${url}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

function sparql(query: string): Promise<Buffer> {
  return download('https://query.wikidata.org/sparql', {
    headers: {
      'Content-Type': 'application/sparql-query',
      Accept: 'application/sparql-results+json',
    },
    body: query,
  });
}

/** A query on the QLever Wikidata mirror, as tab-separated values. */
function qlever(query: string): Promise<Buffer> {
  const body = new URLSearchParams({ query }).toString();
  return download('https://qlever.dev/api/wikidata', {
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'text/tab-separated-values',
    },
    body,
  });
}

/** The labels query for the name items of a count result. */
function labelsQuery(countResult: Buffer): string {
  const parsed = JSON.parse(countResult.toString('utf8')) as {
    results: { bindings: { name?: { value: string } }[] };
  };
  const ids = parsed.results.bindings
    .map((row) => row.name?.value.split('/').pop() ?? '')
    .filter((id) => /^Q\d+$/u.test(id))
    .sort();
  const template = readFileSync(join(OPENDATA, 'queries', 'labels.rq'), 'utf8');
  return template.replace('{{NAMES}}', ids.map((id) => `wd:${id}`).join(' '));
}

/** A data.gov.sg dataset's current download (a short-lived signed URL). */
async function dataGovSg(datasetId: string): Promise<Buffer> {
  const poll = await download(
    `https://api-open.data.gov.sg/v1/public/api/datasets/${datasetId}/poll-download`,
  );
  const { data } = JSON.parse(poll.toString('utf8')) as {
    data?: { url?: string };
  };
  if (typeof data?.url !== 'string') throw new Error('no download URL');
  return download(data.url);
}

async function bytesOf(
  sourceId: string,
  file: SourceFile,
  dir: string,
): Promise<Buffer> {
  if (file.datagovsg !== undefined) return dataGovSg(file.datagovsg);
  if (file.query !== undefined) {
    return sparql(readFileSync(join(OPENDATA, 'queries', file.query), 'utf8'));
  }
  if (file.qlever !== undefined) {
    return qlever(readFileSync(join(OPENDATA, 'queries', file.qlever), 'utf8'));
  }
  if (file.labelsOf !== undefined) {
    return sparql(labelsQuery(readFileSync(join(dir, file.labelsOf))));
  }
  throw new Error(`${sourceId}/${file.name}: no way to fetch it`);
}

const sources = readSources();
let failures = 0;
for (const source of sources.sources) {
  if (only !== null && source.id !== only) continue;
  const dir = join(RAW, source.id);
  mkdirSync(dir, { recursive: true });
  for (const file of source.files) {
    const target = join(dir, file.name);
    const kept = existsSync(target) ? await hashFile(target) : null;
    if (!update && kept !== null && kept.sha256 === file.sha256) {
      console.log(`ok       ${source.id}/${file.name}`);
      continue;
    }
    if (update && kept !== null && file.sha256 === null) {
      // Downloaded by an update that stopped before recording it.
      file.sha256 = kept.sha256;
      file.bytes = kept.bytes;
      file.retrieved = today;
      writeSources(sources);
      console.log(`recorded ${source.id}/${file.name} (downloaded earlier)`);
      continue;
    }
    const { url } = file;
    const fetched = await withRetries(`${source.id}/${file.name}`, async () => {
      if (url !== undefined) return downloadToFile(url, target);
      const bytes = await bytesOf(source.id, file, dir);
      writeFileSync(target, bytes);
      return { sha256: sha256(bytes), bytes: bytes.length };
    });
    const actual = fetched.sha256;
    if (update) {
      if (actual !== file.sha256) file.retrieved = today;
      file.sha256 = actual;
      file.bytes = fetched.bytes;
      // Saved after each file, so a later failure keeps what was recorded.
      writeSources(sources);
      console.log(`recorded ${source.id}/${file.name} ${actual}`);
    } else if (actual === file.sha256) {
      console.log(`fetched  ${source.id}/${file.name}`);
    } else {
      failures += 1;
      console.log(
        `CHANGED  ${source.id}/${file.name}: expected ${String(file.sha256)}, got ${actual} (rerun with --update and review)`,
      );
    }
  }
}

if (failures > 0) {
  throw new Error(
    `${failures.toString()} file(s) differ from the pinned checksums`,
  );
}
console.log(update ? 'Checksums recorded.' : 'All open-data files verified.');
