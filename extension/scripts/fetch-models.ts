/**
 * Installs the model files listed in models.json into public/models/ and
 * verifies each one against its pinned size and SHA-256. Development time
 * only: the extension itself never downloads models.
 *
 * The files come from the model's GitHub release (one asset per file), or,
 * with `--from <dir>`, from a local folder holding the same assets (e.g. the
 * output of ml/convert/convert.py or ml/train/export.py, before the release
 * exists). Either way the pinned checksums decide. Every listed model is
 * installed (the shipped one and the fallback, src/shared/ner-model.ts), or
 * only the one named with `--model <id>` (needed with `--from`).
 *
 * Usage: npm run models:fetch [-- --model <id>] [-- --from <dir>]
 */
import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import manifest from './models.json' with { type: 'json' };

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const modelsDir = join(root, 'public', 'models');

interface ModelFile {
  /** Where the file goes under public/models/<id>/. */
  path: string;
  /** The release asset's name. */
  asset: string;
  size: number;
  sha256: string;
}

function sha256OfFile(file: string): Promise<string> {
  return new Promise((done, fail) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', fail)
      .on('end', () => {
        done(hash.digest('hex'));
      });
  });
}

function fromArgument(): string | null {
  const index = process.argv.indexOf('--from');
  if (index === -1) return null;
  const dir = process.argv[index + 1];
  if (dir === undefined) throw new Error('--from needs a folder');
  return resolve(dir);
}

async function source(
  repo: string,
  tag: string,
  file: ModelFile,
  localDir: string | null,
): Promise<Buffer> {
  if (localDir !== null) return readFileSync(join(localDir, file.asset));
  const url = `https://github.com/${repo}/releases/download/${tag}/${file.asset}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`download failed (${response.status.toString()}): ${url}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

async function install(
  id: string,
  repo: string,
  tag: string,
  file: ModelFile,
  localDir: string | null,
): Promise<void> {
  const target = join(modelsDir, id, file.path);
  if (existsSync(target) && (await sha256OfFile(target)) === file.sha256) {
    console.log(`ok       ${id}/${file.path}`);
    return;
  }
  const bytes = await source(repo, tag, file, localDir);
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== file.size || actual !== file.sha256) {
    throw new Error(
      `checksum mismatch for ${id}/${file.path}: expected ${file.sha256} (${file.size.toString()} bytes), got ${actual} (${bytes.length.toString()} bytes)`,
    );
  }
  mkdirSync(dirname(target), { recursive: true });
  // Write next to the target first, so a partial file never looks complete.
  const partial = `${target}.partial`;
  await writeFile(partial, bytes);
  rmSync(target, { force: true });
  renameSync(partial, target);
  console.log(
    `${localDir === null ? 'fetched ' : 'copied  '} ${id}/${file.path}`,
  );
}

function modelArgument(): string | null {
  const index = process.argv.indexOf('--model');
  if (index === -1) return null;
  const id = process.argv[index + 1];
  if (id === undefined) throw new Error('--model needs a model id');
  if (!manifest.models.some((model) => model.id === id))
    throw new Error(`no model "${id}" in models.json`);
  return id;
}

const localDir = fromArgument();
const only = modelArgument();
const models = manifest.models.filter(
  (model) => only === null || model.id === only,
);
if (localDir !== null && models.length > 1)
  throw new Error('--from installs one model: name it with --model <id>');
for (const model of models) {
  for (const file of model.files) {
    await install(
      model.id,
      model.release.repo,
      model.release.tag,
      file,
      localDir,
    );
  }
}
console.log('All model files verified.');
