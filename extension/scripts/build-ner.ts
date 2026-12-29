/**
 * Builds the NER offscreen document and its model worker as static files
 * (offscreen-ner.html, offscreen-ner.js, ner-worker.js), outside WXT's page
 * pipeline, the same way as the detection module. Reasons:
 * - the files are the same in every build, including the dev server, whose
 *   own pages load scripts from localhost (a worker URL resolved there would
 *   point outside the extension);
 * - ONNX Runtime is bundled in its "external WASM" form: the worker gets
 *   ort.wasm.min.mjs, which never references a .wasm file itself, so no
 *   bundler emits a copy; the one wasm and its loader are copied to ort/ and
 *   loaded from there (wasmPaths). Transformers.js imports the WebGPU build;
 *   it is aliased to the WASM-only build (WebGPU is not used).
 */
import { selectNerModel } from '../src/shared/ner-model.ts';
import { fileURLToPath } from 'node:url';
import { build, defaultClientConditions } from 'vite';

/** The model this build ships (src/shared/ner-model.ts). */
const BUILD_NER_MODEL = selectNerModel(process.env.PROMPTVEIL_NER_MODEL);

const WORKER_ENTRY = fileURLToPath(
  new URL('../src/offscreen/ner-worker.ts', import.meta.url),
);
const DOCUMENT_ENTRY = fileURLToPath(
  new URL('../src/offscreen/ner-offscreen.ts', import.meta.url),
);

/** The ONNX Runtime files the worker loads from ort/ (WASM, no WebGPU). */
export const NER_ORT_FILES = [
  'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.wasm',
] as const;

export const NER_WORKER_FILE = 'ner-worker.js';
export const NER_DOCUMENT_SCRIPT = 'offscreen-ner.js';

interface OutputItem {
  type: string;
  isEntry?: boolean;
  code?: string;
  fileName?: string;
}

function outputItems(result: unknown): OutputItem[] {
  const outputs: readonly unknown[] = Array.isArray(result) ? result : [result];
  const items: OutputItem[] = [];
  for (const output of outputs) {
    if (
      typeof output === 'object' &&
      output !== null &&
      'output' in output &&
      Array.isArray(output.output)
    ) {
      items.push(...(output.output as OutputItem[]));
    }
  }
  return items;
}

async function bundle(
  entry: string,
  name: string,
  mode: string,
): Promise<string> {
  const result: unknown = await build({
    configFile: false,
    logLevel: 'warn',
    mode,
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
      __PROMPTVEIL_NER_MODEL__: JSON.stringify(BUILD_NER_MODEL),
    },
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
    build: {
      write: false,
      target: 'esnext',
      minify: true,
      lib: { entry, formats: ['es'], fileName: name },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  });
  const items = outputItems(result);
  // Any emitted asset (a .wasm in particular) would be a second copy.
  const assets = items.filter((item) => item.type === 'asset');
  if (assets.length > 0) {
    throw new Error(
      `NER ${name} build emitted assets: ${assets.map((a) => a.fileName ?? '?').join(', ')}`,
    );
  }
  const code = items.find(
    (item) => item.type === 'chunk' && item.isEntry === true,
  )?.code;
  if (code === undefined)
    throw new Error(`NER ${name} build produced no entry chunk`);
  return code;
}

const PAGE = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>PromptVeil NER</title>
    <script type="module" src="/${NER_DOCUMENT_SCRIPT}"></script>
  </head>
  <body></body>
</html>
`;

export interface NerAssets {
  readonly worker: string;
  readonly documentScript: string;
  readonly page: string;
}

export async function buildNerAssets(mode: string): Promise<NerAssets> {
  const [worker, documentScript] = await Promise.all([
    bundle(WORKER_ENTRY, 'ner-worker', mode),
    bundle(DOCUMENT_ENTRY, 'offscreen-ner', mode),
  ]);
  return { worker, documentScript, page: PAGE };
}
