/**
 * DEFLATE for the upload guard's file reading (core/files/extract.ts),
 * with the platform's DecompressionStream. A corrupt stream rejects with
 * a TypeError.
 */
import type { Inflate } from '@/src/core/files/extract.ts';

async function run(
  format: 'deflate' | 'deflate-raw',
  bytes: Uint8Array,
): Promise<Uint8Array> {
  // A copy on its own ArrayBuffer (a view may sit on a shared buffer).
  const stream = new Blob([new Uint8Array(bytes)])
    .stream()
    .pipeThrough(new DecompressionStream(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export const platformInflate: Inflate = {
  raw: (bytes) => run('deflate-raw', bytes),
  zlib: (bytes) => run('deflate', bytes),
};
