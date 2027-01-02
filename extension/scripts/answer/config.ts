/** Shared settings of the answer-quality evaluation (P13). */
import { fileURLToPath } from 'node:url';

const root = (path: string): string =>
  fileURLToPath(new URL(`../../../${path}`, import.meta.url));

/** The model that answers every condition (a fast chat model). */
export const ANSWER_MODEL = 'gemini-3.5-flash-lite';
/**
 * The judge: an open model of another family (Gemma 4, 31B), so it does
 * not grade its own family's writing. gemini-3.5-flash was the first
 * choice; its free daily quota (about 20 requests) could not judge 210
 * tasks (its 19 judgements, under an earlier prompt, are unused).
 */
export const JUDGE_MODEL = 'gemma-4-31b-it';
/** Semantic similarity of answers. */
export const EMBED_MODEL = 'gemini-embedding-001';

/** SHA-256 of eval/answer/tasks.jsonl (checked by every step). */
export const TASKS_SHA256 =
  '5cbc44621520e48da4854c4ac8dda75aa77d592cd51196aed38bf904816f9823';

export const PATHS = {
  tasks: root('eval/answer/tasks.jsonl'),
  /** PromptVeil condition: masked prompt, answer, restored answer. */
  standIns: root('eval/answer/standins.jsonl'),
  generations: root('eval/answer/cache/generations.jsonl'),
  judgements: root('eval/answer/cache/judgements.jsonl'),
  /** Large; not committed (rebuilt from the API when missing). */
  embeddings: root('eval/answer/cache/embeddings.jsonl'),
  results: root('eval/results/answer'),
} as const;
