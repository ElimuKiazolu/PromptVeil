/**
 * The sentence-embedding model (FB-1.4) as concept matching uses it: a
 * loaded Transformers.js tokenizer and feature-extraction model, one text
 * at a time (no padding), mean-pooled and normalised (core/concepts/
 * pool.ts).
 *
 * Shared by the model worker (ner-worker.ts) and the calibration script
 * (scripts/calibrate-concepts.ts), so both embed text the same way.
 */
import {
  Tensor,
  type PreTrainedModel,
  type PreTrainedTokenizer,
} from '@huggingface/transformers';
import { EmbeddingError, meanPooled } from '../core/concepts/pool.ts';
import { EMBED_DIMENSIONS, EMBED_MAX_TOKENS } from '../shared/embed-model.ts';

export interface EmbedModel {
  embed(text: string): Promise<Float32Array>;
}

function tensorOf(value: unknown, name: string): Tensor {
  if (!(value instanceof Tensor)) {
    throw new EmbeddingError(`tokenizer gave no ${name}`);
  }
  return value;
}

export function createEmbedModel(
  tokenizer: PreTrainedTokenizer,
  model: PreTrainedModel,
): EmbedModel {
  return {
    async embed(text) {
      const encoded: unknown = tokenizer(text, {
        truncation: true,
        max_length: EMBED_MAX_TOKENS,
      });
      if (typeof encoded !== 'object' || encoded === null) {
        throw new EmbeddingError('tokenizer gave nothing');
      }
      const inputs: Record<string, Tensor> = {
        input_ids: tensorOf(Reflect.get(encoded, 'input_ids'), 'input ids'),
        attention_mask: tensorOf(
          Reflect.get(encoded, 'attention_mask'),
          'attention mask',
        ),
      };
      const types: unknown = Reflect.get(encoded, 'token_type_ids');
      if (types instanceof Tensor) inputs.token_type_ids = types;
      const output: unknown = await model(inputs);
      const hidden: unknown =
        typeof output === 'object' && output !== null
          ? Reflect.get(output, 'last_hidden_state')
          : null;
      if (!(hidden instanceof Tensor) || hidden.dims.length !== 3) {
        throw new EmbeddingError('no hidden states');
      }
      const [, tokens, width] = hidden.dims;
      const data = hidden.data;
      if (
        tokens === undefined ||
        width !== EMBED_DIMENSIONS ||
        !(data instanceof Float32Array)
      ) {
        throw new EmbeddingError('unexpected hidden state shape');
      }
      const vector = meanPooled(data, tokens, width);
      hidden.dispose();
      return vector;
    },
  };
}
