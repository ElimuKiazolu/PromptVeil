/**
 * A small reader for gzip-compressed tar files (ustar and the GNU long-name
 * entry), enough for the SCOWL release, without a dependency.
 */
import { gunzipSync } from 'node:zlib';

export interface TarEntry {
  readonly name: string;
  readonly data: Buffer;
}

const BLOCK = 512;

const text = (header: Buffer, start: number, length: number): string => {
  const field = header.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.subarray(0, end < 0 ? field.length : end).toString('utf8');
};

/** The regular files of a .tar.gz, in order. */
export function readTarGz(archive: Buffer): TarEntry[] {
  const tar = gunzipSync(archive);
  const out: TarEntry[] = [];
  let longName: string | null = null;
  for (let at = 0; at + BLOCK <= tar.length;) {
    const header = tar.subarray(at, at + BLOCK);
    if (header.every((byte) => byte === 0)) break;
    const size = Number.parseInt(text(header, 124, 12).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new Error('bad tar header');
    const type = String.fromCharCode(header[156] ?? 0);
    const data = tar.subarray(at + BLOCK, at + BLOCK + size);
    const prefix = text(header, 345, 155);
    const name =
      longName ?? (prefix === '' ? '' : `${prefix}/`) + text(header, 0, 100);
    longName = null;
    if (type === 'L') longName = data.toString('utf8').replace(/\0+$/u, '');
    else if (type === '0' || type === '\0') out.push({ name, data });
    at += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  }
  return out;
}
