import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultClientConditions } from 'vite';
import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';
import { buildDetectionModule } from './scripts/build-detection.ts';
import {
  buildNerAssets,
  NER_DOCUMENT_SCRIPT,
  NER_ORT_FILES,
  NER_WORKER_FILE,
} from './scripts/build-ner.ts';
import { NER_MODEL_ID, NER_OFFSCREEN_PAGE } from './src/shared/ner-model.ts';

/**
 * The detection module, loaded by the ChatGPT content script after the page
 * has started (see scripts/build-detection.ts).
 */
const DETECTION_MODULE = 'detection.js';

/** Pages that exist only in benchmark builds (the NER benchmark). */
const BENCH_ENTRYPOINTS = new Set(['bench', 'offscreen-bench']);

/** Pages that exist only in the NER development build. */
const NER_ENTRYPOINTS = new Set(['ner-test']);

/**
 * Benchmark builds: `npm run bench:build` (cross-origin isolated, so
 * multi-threaded WASM can be measured) and `npm run bench:build:nocoi` (not
 * isolated, for comparison). Bundled builds rather than the dev server, whose
 * pages load their scripts from localhost. entrypoints/background.ts checks
 * the same mode names.
 */
const BENCH_MODES: Partial<Record<string, { crossOriginIsolated: boolean }>> = {
  bench: { crossOriginIsolated: true },
  'bench-nocoi': { crossOriginIsolated: false },
};

/**
 * The NER development build (`npm run ner:build`, .output/chrome-mv3-ner):
 * the NER service, its offscreen document, the model and a test page. Other
 * builds get none of them until NER is wired into sends (P7.2).
 */
const NER_MODE = 'ner';

const withModel = (mode: string): boolean =>
  mode === NER_MODE || BENCH_MODES[mode] !== undefined;

/** Count of .wasm files under a folder (recursive). */
function wasmFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...wasmFiles(path));
    else if (entry.name.endsWith('.wasm')) found.push(path);
  }
  return found;
}

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  // Chrome ignores the flag used to auto-load extensions, so loading is manual:
  // run `npm run dev`, then "Load unpacked" on .output/chrome-mv3-dev once.
  webExt: { disabled: true },
  vite: () => ({
    plugins: [tailwindcss()],
    // ONNX Runtime in its WASM-only, external-WASM form (see
    // scripts/build-ner.ts): the benchmark worker gets the same build, so no
    // bundler emits a second copy of the wasm.
    resolve: {
      alias: [
        {
          find: /^onnxruntime-web\/webgpu$/,
          replacement: 'onnxruntime-web/wasm',
        },
      ],
      conditions: [
        'onnxruntime-web-use-extern-wasm',
        ...defaultClientConditions,
      ],
    },
    // The benchmark worker is a module worker; ES output keeps
    // Transformers.js's dynamic imports working inside it.
    worker: { format: 'es' },
  }),
  hooks: {
    'entrypoints:resolved': (wxt, entrypoints) => {
      const mode = wxt.config.mode;
      for (let i = entrypoints.length - 1; i >= 0; i -= 1) {
        const name = entrypoints[i]?.name ?? '';
        const drop =
          (BENCH_ENTRYPOINTS.has(name) && !BENCH_MODES[mode]) ||
          (NER_ENTRYPOINTS.has(name) && mode !== NER_MODE);
        if (drop) entrypoints.splice(i, 1);
      }
    },
    'prepare:publicPaths': (_wxt, paths) => {
      paths.push(DETECTION_MODULE);
    },
    'build:publicAssets': async (wxt, files) => {
      const mode = wxt.config.mode;
      files.push({
        relativeDest: DETECTION_MODULE,
        contents: await buildDetectionModule(mode),
      });
      // Model files only where NER runs; only the shipped model's folder.
      for (let i = files.length - 1; i >= 0; i -= 1) {
        // Paths use the platform separator (backslashes on Windows).
        const dest = files[i]?.relativeDest.replace(/\\/g, '/') ?? '';
        if (!dest.startsWith('models/')) continue;
        if (!withModel(mode) || !dest.startsWith(`models/${NER_MODEL_ID}/`)) {
          files.splice(i, 1);
        }
      }
      if (!withModel(mode)) return;
      for (const name of NER_ORT_FILES) {
        files.push({
          absoluteSrc: fileURLToPath(
            new URL(
              `node_modules/onnxruntime-web/dist/${name}`,
              import.meta.url,
            ),
          ),
          relativeDest: `ort/${name}`,
        });
      }
      if (mode !== NER_MODE) return;
      const ner = await buildNerAssets(mode);
      files.push(
        { relativeDest: NER_WORKER_FILE, contents: ner.worker },
        { relativeDest: NER_DOCUMENT_SCRIPT, contents: ner.documentScript },
        { relativeDest: NER_OFFSCREEN_PAGE, contents: ner.page },
      );
    },
    // One ONNX Runtime wasm at most in any build: a second copy would add
    // 14–27 MB to the package for nothing.
    'build:done': (wxt) => {
      const found = wasmFiles(wxt.config.outDir);
      if (found.length > 1) {
        throw new Error(
          `build contains ${found.length.toString()} .wasm files, expected at most 1: ${found.join(', ')}`,
        );
      }
    },
  },
  manifest: ({ mode, command }) => ({
    name: 'PromptVeil',
    version: '0.5.0',
    description:
      'Masks personal data in prompts to AI chatbots with realistic stand-ins and restores it in the replies. Runs entirely on your device.',
    permissions: ['storage', 'unlimitedStorage', 'offscreen', 'alarms'],
    host_permissions: [
      'https://chatgpt.com/*',
      'https://gemini.google.com/*',
      'https://claude.ai/*',
    ],
    // Only the content script on chatgpt.com reads them (the detection
    // module and the stand-in word lists), through URLs that change per
    // browser session, so pages cannot use them to detect the extension.
    web_accessible_resources: [
      {
        resources: [DETECTION_MODULE, 'data/*.json'],
        matches: ['https://chatgpt.com/*'],
        use_dynamic_url: true,
      },
    ],
    // Bundled builds may connect only to the extension's own files, so no
    // extension page (offscreen document, worker, popup) can reach the
    // network even if a library default pointed at a CDN. The dev server's
    // pages talk to localhost and keep the default.
    content_security_policy: {
      extension_pages:
        command === 'build'
          ? "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; connect-src 'self'"
          : "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
    // Cross-origin isolation for every extension page (SharedArrayBuffer for
    // multi-threaded WASM in the NER offscreen document). Not under the dev
    // server, whose pages load scripts from localhost without the headers
    // isolation requires, nor in the non-isolated comparison benchmark.
    ...(command === 'build' && BENCH_MODES[mode]?.crossOriginIsolated !== false
      ? {
          cross_origin_embedder_policy: { value: 'require-corp' },
          cross_origin_opener_policy: { value: 'same-origin' },
        }
      : {}),
  }),
});
