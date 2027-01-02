import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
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
import { NER_OFFSCREEN_PAGE, selectNerModel } from './src/shared/ner-model.ts';
import { EMBED_MODEL_ID } from './src/shared/embed-model.ts';
import { DASHBOARD_MATCH } from './src/shared/dashboard-protocol.ts';

/**
 * The detection module, loaded by the ChatGPT content script after the page
 * has started (see scripts/build-detection.ts).
 */
const DETECTION_MODULE = 'detection.js';

/** Pages that exist only in benchmark builds (the NER benchmark). */
const BENCH_ENTRYPOINTS = new Set(['bench', 'offscreen-bench']);

/**
 * Entrypoints that exist only in development builds: the NER test page and
 * Gemini request discovery (both of its content scripts).
 */
const DEV_ENTRYPOINTS = new Set([
  'ner-test',
  // Assisted live checks (P8.6): the panel page.
  'live-check',
  'gemini-discover',
  'gemini-discover-net',
]);

/**
 * Gemini's content scripts (adapter, request net, discovery). Owner
 * decision (15 Dec 2026, P8.3 fix): until Gemini passes its live checks,
 * production builds do not run on gemini.google.com at all (no content
 * scripts, no host permission, no web-accessible files there); development
 * builds (dev server, devlogs, e2e, measure) keep them so work continues.
 * build:done refuses a production manifest that names Gemini.
 */
const GEMINI_ENTRYPOINTS = new Set([
  'gemini',
  'gemini-net',
  'gemini-discover',
  'gemini-discover-net',
]);
const GEMINI_ORIGIN = 'https://gemini.google.com/*';

/** True when a build of this mode runs on gemini.google.com. */
const runsOnGemini = (mode: string): boolean => mode !== 'production';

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

/** The NER model this build ships (src/shared/ner-model.ts). */
const NER_MODEL_ID = selectNerModel(process.env.PROMPTVEIL_NER_MODEL);

/**
 * NFR4: the package (the zip users download), and the NER model in it,
 * stay under these sizes; the sentence-embedding model of concept masking
 * (FB-1.4) under its own. Unpacked, the extension is larger (int8 weights
 * compress by about a fifth); the build prints both.
 */
const MAX_PACKAGE_BYTES = 100 * 1000 * 1000;
const MAX_MODEL_BYTES = 70 * 1000 * 1000;
const MAX_EMBED_MODEL_BYTES = 30 * 1000 * 1000;
/** Per-file overhead of a zip entry (local header, central directory). */
const ZIP_ENTRY_BYTES = 128;

/** The model files a build must contain (scripts/models.json pins them). */
const MODEL_FILES = [
  'onnx/model_quantized.onnx',
  'config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'special_tokens_map.json',
];

/** Bytes under a folder (recursive). */
function folderBytes(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    total += entry.isDirectory() ? folderBytes(path) : statSync(path).size;
  }
  return total;
}

/**
 * The size of a zip of a folder (recursive): every file deflated at the
 * highest level, as `wxt zip` writes it, plus each entry's headers.
 */
function zippedBytes(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    total += entry.isDirectory()
      ? zippedBytes(path)
      : deflateRawSync(readFileSync(path), { level: 9 }).length +
        ZIP_ENTRY_BYTES +
        2 * entry.name.length;
  }
  return total;
}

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

/** The JavaScript files under a folder (recursive), models left out. */
function scriptFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'models') found.push(...scriptFiles(path));
    } else if (/\.m?js$/.test(entry.name)) found.push(path);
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
    define: { __PROMPTVEIL_NER_MODEL__: JSON.stringify(NER_MODEL_ID) },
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
          (DEV_ENTRYPOINTS.has(name) && mode === 'production') ||
          (GEMINI_ENTRYPOINTS.has(name) && !runsOnGemini(mode));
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
      // Only the shipped models' folders (other models fetched for
      // comparisons stay out of the package): the NER model and the
      // sentence-embedding model of concept masking (FB-1.4).
      for (let i = files.length - 1; i >= 0; i -= 1) {
        // Paths use the platform separator (backslashes on Windows).
        const dest = files[i]?.relativeDest.replace(/\\/g, '/') ?? '';
        if (!dest.startsWith('models/')) continue;
        if (
          !dest.startsWith(`models/${NER_MODEL_ID}/`) &&
          !dest.startsWith(`models/${EMBED_MODEL_ID}/`)
        ) {
          files.splice(i, 1);
        }
      }
      // The in-page layer's typeface (src/ui/layer/font.ts), 400 and 500.
      for (const weight of ['400', '500']) {
        files.push({
          absoluteSrc: fileURLToPath(
            new URL(
              `node_modules/@fontsource/instrument-sans/files/instrument-sans-latin-${weight}-normal.woff2`,
              import.meta.url,
            ),
          ),
          relativeDest: `fonts/instrument-sans-${weight}.woff2`,
        });
      }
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
      const ner = await buildNerAssets(mode);
      files.push(
        { relativeDest: NER_WORKER_FILE, contents: ner.worker },
        { relativeDest: NER_DOCUMENT_SCRIPT, contents: ner.documentScript },
        { relativeDest: NER_OFFSCREEN_PAGE, contents: ner.page },
      );
    },
    // One ONNX Runtime wasm at most in any build: a second copy would add
    // 14–27 MB to the package for nothing. The model must be there (sends
    // fail closed without it) and the package within NFR4.
    'build:done': (wxt) => {
      const outDir = wxt.config.outDir;
      const found = wasmFiles(outDir);
      if (found.length > 1) {
        throw new Error(
          `build contains ${found.length.toString()} .wasm files, expected at most 1: ${found.join(', ')}`,
        );
      }
      const modelDir = join(outDir, 'models', NER_MODEL_ID);
      const missing = MODEL_FILES.filter(
        (file) => !existsSync(join(modelDir, file)),
      );
      if (missing.length > 0) {
        throw new Error(
          `the NER model is missing from the build (${missing.join(', ')}): run \`npm run models:fetch\` first`,
        );
      }
      const modelBytes = folderBytes(modelDir);
      if (modelBytes > MAX_MODEL_BYTES) {
        throw new Error(
          `model is ${modelBytes.toString()} bytes, over the ${MAX_MODEL_BYTES.toString()}-byte limit (NFR4)`,
        );
      }
      const embedDir = join(outDir, 'models', EMBED_MODEL_ID);
      const missingEmbed = MODEL_FILES.filter(
        (file) => !existsSync(join(embedDir, file)),
      );
      if (missingEmbed.length > 0) {
        throw new Error(
          `the sentence-embedding model is missing from the build (${missingEmbed.join(', ')}): run \`npm run models:fetch\` first`,
        );
      }
      const embedBytes = folderBytes(embedDir);
      if (embedBytes > MAX_EMBED_MODEL_BYTES) {
        throw new Error(
          `the sentence-embedding model is ${embedBytes.toString()} bytes, over the ${MAX_EMBED_MODEL_BYTES.toString()}-byte limit`,
        );
      }
      const packageBytes = zippedBytes(outDir);
      wxt.logger.info(
        `package: ${(packageBytes / 1e6).toFixed(2)} MB zipped, ${(folderBytes(outDir) / 1e6).toFixed(2)} MB unpacked`,
      );
      if (packageBytes > MAX_PACKAGE_BYTES) {
        throw new Error(
          `package is ${packageBytes.toString()} bytes zipped, over the ${MAX_PACKAGE_BYTES.toString()}-byte limit (NFR4)`,
        );
      }
      // Development-only entrypoints must never ship (Gemini discovery logs
      // request shapes; the NER test page).
      if (wxt.config.mode === 'production') {
        const manifest = readFileSync(join(outDir, 'manifest.json'), 'utf8');
        const leaked = [...DEV_ENTRYPOINTS].filter((name) =>
          manifest.includes(name),
        );
        if (leaked.length > 0) {
          throw new Error(
            `production build lists development entrypoints: ${leaked.join(', ')}`,
          );
        }
        // The assisted live checks (P8.6) never ship: no panel page, and no
        // assist code in the content scripts.
        if (existsSync(join(outDir, 'live-check.html'))) {
          throw new Error('production build contains live-check.html');
        }
        const assisted = scriptFiles(outDir).filter((file) =>
          /promptveilAssist|promptveil-assist/.test(readFileSync(file, 'utf8')),
        );
        if (assisted.length > 0) {
          throw new Error(
            `production build contains the assisted live checks: ${assisted.join(', ')}`,
          );
        }
        // Only the dashboard page's origin may message the extension
        // (P16): no other match, no extension IDs, no TLS channel IDs.
        const connectable: unknown = Reflect.get(
          JSON.parse(manifest) as object,
          'externally_connectable',
        );
        if (
          JSON.stringify(connectable) !==
          JSON.stringify({ matches: [DASHBOARD_MATCH] })
        ) {
          throw new Error(
            `production build's externally_connectable must be exactly ${DASHBOARD_MATCH}`,
          );
        }
        // Not on Gemini until it passes live (owner, P8.3 fix).
        if (/gemini/i.test(manifest)) {
          throw new Error(
            'production build names Gemini (content scripts, host permission or web-accessible matches); Gemini stays out of production until it passes its live checks',
          );
        }
      }
    },
  },
  manifest: ({ mode, command }) => ({
    // The store title (owner, 2 Jan 2027); short_name where space is tight.
    name: 'PromptVeil – Realistic Stand-ins for AI Chats',
    short_name: 'PromptVeil',
    version: '1.0.2',
    description:
      'Masks personal data in prompts to AI chatbots with realistic stand-ins and restores it in the replies. Runs entirely on your device.',
    // contextMenus: "Mask with PromptVeil" on selected text (U9).
    permissions: [
      'storage',
      'unlimitedStorage',
      'offscreen',
      'alarms',
      'contextMenus',
    ],
    host_permissions: [
      'https://chatgpt.com/*',
      ...(runsOnGemini(mode) ? [GEMINI_ORIGIN] : []),
      'https://claude.ai/*',
    ],
    // The project website's dashboard page may ask for read-only summaries
    // (src/background/dashboard-host.ts); no other site and no other
    // extension can message the extension.
    externally_connectable: { matches: [DASHBOARD_MATCH] },
    // Only the content scripts on the chat sites read them (the
    // detection module and the stand-in word lists), through URLs that
    // change per browser session, so pages cannot use them to detect the
    // extension.
    web_accessible_resources: [
      {
        resources: [
          DETECTION_MODULE,
          'data/*.json',
          'lists/*.json',
          'fonts/*.woff2',
        ],
        matches: [
          'https://chatgpt.com/*',
          'https://claude.ai/*',
          ...(runsOnGemini(mode) ? [GEMINI_ORIGIN] : []),
        ],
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
