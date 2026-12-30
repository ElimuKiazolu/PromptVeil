/**
 * Shared by the concept scripts (calibrate-concepts.ts, measure tools): the
 * sentence-embedding model under public/models/ through onnxruntime-node,
 * embedding text as the extension does (src/offscreen/embed-model.ts).
 */
import { fileURLToPath } from 'node:url';
import { AutoModel, AutoTokenizer, env } from '@huggingface/transformers';
import {
  createEmbedModel,
  type EmbedModel,
} from '../src/offscreen/embed-model.ts';
import { EMBED_MODEL_ID } from '../src/shared/embed-model.ts';

const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));

export async function loadEmbedModel(
  id: string = EMBED_MODEL_ID,
): Promise<EmbedModel> {
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = at('../public/models/');
  const tokenizer = await AutoTokenizer.from_pretrained(id);
  const model = await AutoModel.from_pretrained(id, {
    dtype: 'q8',
    device: 'cpu',
  });
  return createEmbedModel(tokenizer, model);
}
