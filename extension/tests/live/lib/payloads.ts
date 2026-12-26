/**
 * What a captured request carries, per site (pure): the prompt of a
 * message request and the title of a rename. The shapes are the ones the
 * extension's request rules pin (src/adapters).
 */
import type { CapturedRequest, SiteId } from './types.ts';

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
};

const get = (value: unknown, ...path: (string | number)[]): unknown => {
  let current = value;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = Reflect.get(current, key);
  }
  return current;
};

const pathOf = (request: CapturedRequest): string =>
  URL.canParse(request.url) ? new URL(request.url).pathname : '';
const hostOf = (request: CapturedRequest): string =>
  URL.canParse(request.url) ? new URL(request.url).hostname : '';

/** ChatGPT: POST /backend-api/(f/)conversation, messages[].content.parts. */
function chatgptPrompt(request: CapturedRequest): string | null {
  if (
    request.method !== 'POST' ||
    hostOf(request) !== 'chatgpt.com' ||
    !/^\/backend-api\/(?:f\/)?conversation\/?$/.test(pathOf(request))
  ) {
    return null;
  }
  const messages = get(parseJson(request.body), 'messages');
  if (!Array.isArray(messages)) return null;
  const parts = messages.flatMap((message: unknown) => {
    const list = get(message, 'content', 'parts');
    return Array.isArray(list)
      ? list.filter((part): part is string => typeof part === 'string')
      : [];
  });
  return parts.length > 0 ? parts.join('\n') : null;
}

/** claude.ai: POST …/chat_conversations/<id>/(retry_)completion {prompt}. */
function claudePrompt(request: CapturedRequest): string | null {
  if (
    request.method !== 'POST' ||
    hostOf(request) !== 'claude.ai' ||
    !/\/chat_conversations\/[^/]+\/(?:retry_)?completion\/?$/.test(
      pathOf(request),
    )
  ) {
    return null;
  }
  const prompt = get(parseJson(request.body), 'prompt');
  return typeof prompt === 'string' ? prompt : null;
}

/** Gemini: executeGraphqlStream, req<N>___data__ → … → query.text. */
function geminiPrompt(request: CapturedRequest): string | null {
  if (
    request.method !== 'POST' ||
    hostOf(request) !== 'geminiweb-pa.clients6.google.com' ||
    !/^\/v1\/executeGraphqlStream\/?$/.test(pathOf(request))
  ) {
    return null;
  }
  const prompts: string[] = [];
  for (const [key, value] of new URLSearchParams(request.body)) {
    if (!/^req\d+___data__$/.test(key)) continue;
    const variables = get(parseJson(value), 'start', 'variablesJson');
    if (typeof variables !== 'string') continue;
    const text = get(parseJson(variables), 'input', 'request', 'query', 'text');
    if (typeof text === 'string') prompts.push(text);
  }
  return prompts.length > 0 ? prompts.join('\n') : null;
}

/** The prompt a message request carries, or null for any other request. */
export function promptOf(
  site: SiteId,
  request: CapturedRequest,
): string | null {
  switch (site) {
    case 'chatgpt':
      return chatgptPrompt(request);
    case 'claude':
      return claudePrompt(request);
    case 'gemini':
      return geminiPrompt(request);
  }
}

/** The title a rename request carries, or null for any other request. */
export function renameTitleOf(
  site: SiteId,
  request: CapturedRequest,
): string | null {
  const body = parseJson(request.body);
  const path = pathOf(request);
  let title: unknown;
  if (site === 'chatgpt') {
    if (
      request.method !== 'POST' ||
      !/\/conversation\/id\/[^/]+\/rename\/?$/.test(path)
    ) {
      return null;
    }
    title = get(body, 'title');
  } else if (site === 'claude') {
    if (
      request.method !== 'PUT' ||
      !/^\/api\/organizations\/[^/]+\/chat_conversations\/[^/]+\/?$/.test(path)
    ) {
      return null;
    }
    title = get(body, 'name');
  } else {
    if (request.method !== 'POST' || !path.endsWith('/executeQuery'))
      return null;
    title = get(body, 'variables', 'title');
  }
  return typeof title === 'string' ? title : null;
}
