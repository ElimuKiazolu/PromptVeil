/**
 * A sentence embedding from the model's last hidden states (FB-1.4): the
 * mean over the text's tokens, then scaled to length 1, as
 * sentence-transformers' all-MiniLM-L6-v2 pools (its 1_Pooling config:
 * mean of token embeddings; then its Normalize module).
 */

export class EmbeddingError extends Error {
  override readonly name = 'EmbeddingError';
}

/**
 * `hidden` holds `tokens` rows of `width` values (one row per token, the
 * special tokens included, as the model returns them); every token is a
 * real one (one text, no padding).
 */
export function meanPooled(
  hidden: Float32Array,
  tokens: number,
  width: number,
): Float32Array {
  if (tokens <= 0 || width <= 0 || hidden.length !== tokens * width) {
    throw new EmbeddingError('unexpected hidden state shape');
  }
  const out = new Float32Array(width);
  for (let row = 0; row < tokens; row += 1) {
    const offset = row * width;
    for (let c = 0; c < width; c += 1)
      out[c] = (out[c] ?? 0) + (hidden[offset + c] ?? 0);
  }
  let norm = 0;
  for (let c = 0; c < width; c += 1) {
    const value = (out[c] ?? 0) / tokens;
    out[c] = value;
    norm += value * value;
  }
  norm = Math.sqrt(norm);
  if (!Number.isFinite(norm) || norm === 0) {
    throw new EmbeddingError('embedding has no length');
  }
  for (let c = 0; c < width; c += 1) out[c] = (out[c] ?? 0) / norm;
  return out;
}
