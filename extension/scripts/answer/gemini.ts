/**
 * A small Gemini API client for the answer-quality evaluation, with an
 * append-only cache so every answer, judgement and embedding is asked for
 * once and the results can be scored again without the API.
 *
 * The key comes from the GEMINI_API_KEY environment variable and goes in
 * the x-goog-api-key header only; it is never written to a file, a URL or
 * a message. Only fictional evaluation texts are sent.
 *
 * Rate limits: a 429 with a retry delay waits that long and tries again; a
 * daily quota stops the run with DailyQuotaError (the cache keeps what was
 * done, so the next run continues). 500 and 503, dropped connections and
 * requests without an answer in 3 minutes are retried with growing waits.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

const API = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_TRIES = 8;
/** One request's limit (a thinking judge can take a while). */
const REQUEST_TIMEOUT_MS = 180_000;

export class DailyQuotaError extends Error {
  constructor(model: string) {
    super(`daily quota reached for ${model}; run again later to continue`);
    this.name = 'DailyQuotaError';
  }
}

export class GeminiError extends Error {
  constructor(status: number, message: string) {
    super(`Gemini API ${status.toString()}: ${message}`);
    this.name = 'GeminiError';
  }
}

function apiKey(): string {
  const key = process.env.GEMINI_API_KEY;
  if (key === undefined || key.trim() === '') {
    throw new Error('GEMINI_API_KEY is not set');
  }
  return key.trim();
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export const sha256 = (text: string): string =>
  createHash('sha256').update(text).digest('hex');

/** One JSON object per line, keyed; later lines win. */
export class JsonlCache<T> {
  private readonly entries = new Map<string, T>();
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
    if (!existsSync(path)) return;
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (line.trim() === '') continue;
      const { key, value } = JSON.parse(line) as { key: string; value: T };
      this.entries.set(key, value);
    }
  }

  get(key: string): T | undefined {
    return this.entries.get(key);
  }

  set(key: string, value: T): void {
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, JSON.stringify({ key, value }) + '\n');
    this.entries.set(key, value);
  }

  get size(): number {
    return this.entries.size;
  }
}

interface ApiError {
  error?: {
    code?: number;
    status?: string;
    message?: string;
    details?: {
      '@type'?: string;
      retryDelay?: string;
      violations?: { quotaId?: string }[];
    }[];
  };
}

/** Posts to a model method, with the retries described above. */
async function post(
  model: string,
  method: string,
  body: unknown,
): Promise<unknown> {
  const key = apiKey();
  for (let attempt = 1; ; attempt += 1) {
    let response: Response;
    try {
      response = await fetch(`${API}/${model}:${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      // A dropped or timed-out connection (fetch's TypeError, the abort's
      // TimeoutError) is tried again with growing waits.
      const network =
        error instanceof TypeError ||
        (error instanceof DOMException && error.name === 'TimeoutError');
      if (!network || attempt >= MAX_TRIES) throw error;
      await sleep(Math.min(120_000, 4000 * 2 ** (attempt - 1)));
      continue;
    }
    const text = await response.text();
    if (response.ok) return JSON.parse(text) as unknown;
    let parsed: ApiError = {};
    try {
      parsed = JSON.parse(text) as ApiError;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    const details = parsed.error?.details ?? [];
    const message = (parsed.error?.message ?? response.statusText).slice(
      0,
      300,
    );
    if (response.status === 429) {
      const daily = details.some((detail) =>
        (detail.violations ?? []).some((v) => /PerDay/i.test(v.quotaId ?? '')),
      );
      if (daily) throw new DailyQuotaError(model);
      const delay = details.find(
        (detail) => detail.retryDelay !== undefined,
      )?.retryDelay;
      const seconds = delay === undefined ? 30 : Number.parseFloat(delay);
      if (attempt >= MAX_TRIES) throw new GeminiError(429, message);
      await sleep((Number.isFinite(seconds) ? seconds : 30) * 1000 + 1000);
      continue;
    }
    if (
      (response.status === 500 || response.status === 503) &&
      attempt < MAX_TRIES
    ) {
      await sleep(Math.min(120_000, 4000 * 2 ** (attempt - 1)));
      continue;
    }
    throw new GeminiError(response.status, message);
  }
}

export interface Generation {
  readonly text: string;
  readonly finishReason: string;
  readonly modelVersion: string;
}

interface GenerateResponse {
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean }[] };
    finishReason?: string;
  }[];
  modelVersion?: string;
}

function generationOf(response: unknown): Generation {
  const parsed = response as GenerateResponse;
  const candidate = parsed.candidates?.[0];
  const text = (candidate?.content?.parts ?? [])
    .filter((part) => part.thought !== true)
    .map((part) => part.text ?? '')
    .join('');
  return {
    text,
    finishReason: candidate?.finishReason ?? 'NONE',
    modelVersion: parsed.modelVersion ?? '',
  };
}

export interface GenerateOptions {
  readonly model: string;
  readonly prompt: string;
  /** Distinct samples of the same prompt (0 for the first). */
  readonly sample?: number;
  /** generationConfig fields (responseMimeType, responseSchema, …). */
  readonly config?: Readonly<Record<string, unknown>>;
}

const keyOf = (options: GenerateOptions): string =>
  sha256(
    JSON.stringify([
      options.model,
      options.config ?? {},
      options.sample ?? 0,
      options.prompt,
    ]),
  );

/** The cached answer, if this was asked before (no request). */
export function cachedGeneration(
  cache: JsonlCache<Generation>,
  options: GenerateOptions,
): Generation | undefined {
  return cache.get(keyOf(options));
}

/** The model's answer to one user turn, from the cache when asked before. */
export async function generate(
  cache: JsonlCache<Generation>,
  options: GenerateOptions,
): Promise<Generation> {
  const key = keyOf(options);
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const response = await post(options.model, 'generateContent', {
    contents: [{ role: 'user', parts: [{ text: options.prompt }] }],
    ...(options.config === undefined
      ? {}
      : { generationConfig: options.config }),
  });
  const generation = generationOf(response);
  if (
    generation.finishReason !== 'STOP' &&
    generation.finishReason !== 'MAX_TOKENS'
  ) {
    throw new GeminiError(200, `finishReason ${generation.finishReason}`);
  }
  cache.set(key, generation);
  return generation;
}

/** Embeddings of texts (semantic similarity), cached per text. */
export async function embed(
  cache: JsonlCache<number[]>,
  model: string,
  texts: readonly string[],
): Promise<number[][]> {
  const keyOf = (text: string): string => sha256(JSON.stringify([model, text]));
  const missing = [
    ...new Set(texts.filter((t) => cache.get(keyOf(t)) === undefined)),
  ];
  for (let i = 0; i < missing.length; i += 50) {
    const batch = missing.slice(i, i + 50);
    const response = (await post(model, 'batchEmbedContents', {
      requests: batch.map((text) => ({
        model: `models/${model}`,
        content: { parts: [{ text }] },
        taskType: 'SEMANTIC_SIMILARITY',
      })),
    })) as { embeddings?: { values?: number[] }[] };
    const vectors = response.embeddings ?? [];
    if (vectors.length !== batch.length) {
      throw new GeminiError(200, 'embedding count mismatch');
    }
    batch.forEach((text, k) => {
      const values = vectors[k]?.values;
      if (values === undefined) throw new GeminiError(200, 'empty embedding');
      cache.set(keyOf(text), values);
    });
  }
  return texts.map((text) => {
    const values = cache.get(keyOf(text));
    if (values === undefined) throw new Error('embedding missing');
    return values;
  });
}
