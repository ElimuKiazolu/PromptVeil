/**
 * The extension's detection module in Node, for evaluation scripts: the
 * shipped NER model (WASM backend by default, as the browser runs it, or
 * onnxruntime-node), the word and name lists from public/, and one
 * detection runtime per set of home regions, each with default settings
 * except where the caller says otherwise.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  createDetection,
  type DetectionConfig,
  type DetectionRuntime,
} from '../src/core/detect/bundle.ts';
import type { NerBatch } from '../src/core/detect/ner/cache.ts';
import { runNer } from '../src/core/detect/ner/run.ts';
import type { Yielder } from '../src/core/detect/schedule.ts';
import type { CountryCode } from '../src/shared/country.ts';
import { ENTITY_TYPES, type EntityType } from '../src/shared/entities.ts';
import { DEFAULT_SETTINGS } from '../src/shared/settings.ts';
import { loadModel, loadWasmModel } from './ner-eval.ts';

const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));
const readJson = (path: string): unknown =>
  JSON.parse(readFileSync(at(path), 'utf8')) as unknown;

export type Backend = 'wasm' | 'native';

export interface NodeDetectionOptions {
  readonly backend: Backend;
  /** settings.keepPublicNames (default true). */
  readonly keepPublicNames?: boolean;
}

export interface NodeDetection {
  /** Every entity type (the default settings mask all of them). */
  readonly types: ReadonlySet<EntityType>;
  /** The runtime for these home regions (created once per set). */
  runtimeFor(homeRegions: readonly CountryCode[]): DetectionRuntime;
  dispose(): void;
}

export async function createNodeDetection(
  options: NodeDetectionOptions,
): Promise<NodeDetection> {
  const model =
    options.backend === 'wasm' ? await loadWasmModel() : await loadModel();
  const batch: NerBatch = async (texts) => {
    const out = [];
    for (const text of texts) out.push((await runNer(text, model)).spans);
    return out;
  };
  const immediate: Yielder = {
    now: () => 0,
    yieldNow: () => Promise.resolve(),
  };
  const types = new Set<EntityType>(ENTITY_TYPES);
  const nerAccess = {
    batch,
    loadPublicNames: () =>
      Promise.resolve(readJson('../public/lists/public-names.json')),
    loadCommonWords: () =>
      Promise.resolve(readJson('../public/lists/common-words.json')),
    loadOrdinaryWords: () =>
      Promise.resolve(readJson('../public/lists/ordinary-words.json')),
  };
  const wordLoader = (name: string): Promise<unknown> =>
    Promise.resolve(readJson(`../public/data/${name}.json`));
  const runtimes = new Map<string, DetectionRuntime>();
  return {
    types,
    runtimeFor(homeRegions) {
      const key = homeRegions.join(',');
      const existing = runtimes.get(key);
      if (existing !== undefined) return existing;
      const config: DetectionConfig = {
        homeRegions: [...homeRegions],
        preferredRegions: [],
        entityTypes: types,
        idPacks: DEFAULT_SETTINGS.idPacks,
        keepCity: DEFAULT_SETTINGS.keepCity,
        maskPrivateIps: DEFAULT_SETTINGS.maskPrivateIps,
        nerThreshold: DEFAULT_SETTINGS.nerThreshold,
        keepPublicNames:
          options.keepPublicNames ?? DEFAULT_SETTINGS.keepPublicNames,
      };
      const runtime = createDetection(config, immediate, wordLoader, nerAccess);
      runtimes.set(key, runtime);
      return runtime;
    },
    dispose() {
      for (const runtime of runtimes.values()) runtime.dispose();
      runtimes.clear();
    },
  };
}
