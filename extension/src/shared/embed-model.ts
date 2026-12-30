/**
 * The sentence-embedding model concept masking uses (FB-1.4): a folder
 * under public/models/ (scripts/models.json pins its files), loaded by the
 * NER worker in the offscreen document only when the user has defined a
 * concept. English-first: all-MiniLM-L6-v2, int8
 * (ml/embed).
 */
export const EMBED_MODEL_ID = 'promptveil-embed-minilm-1';

/** Values per embedding. */
export const EMBED_DIMENSIONS = 384;

/** Tokens the model reads per text (its training length); longer is cut. */
export const EMBED_MAX_TOKENS = 256;

/**
 * Cosine from which a sentence is about a concept by meaning (FB-1.4),
 * chosen on the validation split of eval/concepts by
 * scripts/calibrate-concepts.ts (ml/calibration/concepts-results.md).
 */
export const CONCEPT_THRESHOLD = 0.25;
