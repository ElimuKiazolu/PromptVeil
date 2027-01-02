/**
 * The local chatgpt.com copy: sanitised ChatGPT fixtures, the page script in
 * page.ts, a nonce-only CSP like ChatGPT's, and a server that stores
 * conversations and records every request, so checks can confirm what
 * reached "the site". A second host (other.test) is a plain page on another
 * site, for leaving and coming back.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { selfSignedCertificate } from './cert.ts';
import { claudePageScript } from './claude-page.ts';
import { geminiPageScript } from './gemini-page.ts';
import { pageScript } from './page.ts';
import { REDEFINE_QUERY, redefineBootScript } from './redefine-boot.ts';

export const SITE_HOST = 'chatgpt.com';
export const OTHER_HOST = 'other.test';
export const CLAUDE_HOST = 'claude.ai';
export const GEMINI_HOST = 'gemini.google.com';
/** Gemini's message host (executeGraphqlStream). */
export const GEMINI_API_HOST = 'geminiweb-pa.clients6.google.com';
const CLAUDE_FIXTURES = new URL(
  '../../fixtures/sites/claude/',
  import.meta.url,
);
const NONCE = 'r3c0rdNonce';
const FIXTURES = new URL('../../fixtures/sites/chatgpt/', import.meta.url);

export interface RecordedRequest {
  readonly host: string;
  readonly method: string;
  readonly url: string;
  readonly body: string;
  readonly at: number;
  /** The check running when the site received it ('' before the first). */
  readonly check: string;
}

export interface Card {
  readonly recipient: string;
  readonly text: string;
}

/** claude.ai's email draft in a reply (owner's capture, 31 Dec 2026). */
export interface Draft {
  readonly subject: string;
  readonly body: string;
}

export interface Reply {
  readonly text: string;
  readonly card?: Card;
  /** claude.ai: an email draft with Copy and "Send via Gmail". */
  readonly draft?: Draft;
  /**
   * claude.ai: a memory line ("Updated memory <file>") shown in the reply,
   * as claude.ai's TurnStatus row (label and file name in sibling spans).
   */
  readonly memory?: string;
}

/**
 * Builds the assistant's reply to a received prompt; null = default. The
 * request is answered when the reply is ready.
 */
export type ReplyHandler = (
  prompt: string,
) => Reply | null | Promise<Reply | null>;

/** Builds a new chat's title from its first prompt; null = default. */
export type TitleHandler = (prompt: string) => string | null;

interface StoredMessage {
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly card?: Card;
  readonly memory?: string;
  readonly draft?: Draft;
}

/** A chat title the site stores (generated, or set by a rename). */
export interface StoredTitle {
  readonly host: string;
  readonly title: string;
}

/** The default title: the first prompt's first seven words. */
function defaultTitle(prompt: string): string {
  return prompt.split(/\s+/u).slice(0, 7).join(' ');
}

/** A file upload the copies received (size only; the bytes are not kept). */
export interface StoredUpload {
  readonly host: string;
  readonly path: string;
  readonly size: number;
}

export interface Site {
  readonly port: number;
  /** File uploads received (the ChatGPT storage PUT, claude.ai's form). */
  readonly uploads: readonly StoredUpload[];
  readonly requests: readonly RecordedRequest[];
  /** The check running now; each request is filed under it. */
  currentCheck: string;
  /** Message texts as the site received them, in order. */
  readonly prompts: readonly string[];
  /** Replaces the reply builder until reset with null. */
  replyWith(handler: ReplyHandler | null): void;
  /** Replaces the title builder for new chats until reset with null. */
  titleWith(handler: TitleHandler | null): void;
  /** Chat titles as the site stores them, by conversation ID. */
  readonly titles: ReadonlyMap<string, StoredTitle>;
  close(): Promise<void>;
}

/** Default replies: echo, plus a writing card for "Draft an email to X". */
function defaultReply(prompt: string): Reply {
  const draft = /^Draft an email to (\S+@[\w.-]+\.[a-z]{2,})/i.exec(prompt);
  if (draft?.[1]) {
    return {
      text: 'Here is a draft you can edit.',
      card: {
        recipient: draft[1],
        text: `Dear team, the plan is below. Copy to ${draft[1]}. Regards`,
      },
    };
  }
  return { text: `Noted: ${prompt}` };
}

function fixture(name: string): string {
  return readFileSync(new URL(name, FIXTURES), 'utf8');
}

/** Marks the fixture element whose text the page fills in. */
function withSlot(html: string, pattern: RegExp): string {
  const replaced = html.replace(
    pattern,
    (_match, open: string) => `${open.replace(/>$/, ' data-slot="">')}</`,
  );
  if (replaced === html) throw new Error('fixture slot not found');
  return replaced;
}

function chatPage(): string {
  const user = withSlot(
    fixture('user-message.html'),
    /(<div class="text-size-chat whitespace-pre-wrap" dir="auto">)[^<]*<\//,
  );
  const reply = withSlot(
    fixture('reply.html'),
    /(<p class="TextBase-hXhSqg Text-lIMP0_" data-d-text-flow="" data-d-component="text">)[^<]*<\//,
  );
  return `<!doctype html><html><head><meta charset="utf-8"><title>ChatGPT</title></head><body>
<nav id="sidebar"><a href="/" id="new-chat">New chat</a><button type="button" id="new-chat-app">New chat (in app)</button><div id="rename"><input id="rename-input" aria-label="Chat name"><button id="rename-save" type="button">Rename</button></div><div id="convs"></div><div id="rows" role="list" style="position:fixed;top:0;right:0;width:220px;max-height:96px;overflow:auto"></div></nav>
<div id="header" style="position:fixed;top:100px;right:0;width:220px"></div>
<div id="attach" style="position:fixed;top:160px;right:0;width:220px"><input type="file" id="upload" multiple aria-label="Attach files"><div id="uploads" role="status"></div></div>
<main id="thread"></main>
<template id="tpl-user">${user}</template>
<template id="tpl-reply">${reply}</template>
<template id="tpl-card">${fixture('reply-writing-block.html')}</template>
${fixture('composer.html')}
<script nonce="${NONCE}">${pageScript()}</script>
</body></html>`;
}

function claudeFixture(name: string): string {
  return readFileSync(new URL(name, CLAUDE_FIXTURES), 'utf8');
}

/** Replaces exactly one match of `pattern` in a fixture. */
function once(html: string, pattern: RegExp, replacement: string): string {
  const replaced = html.replace(pattern, replacement);
  if (replaced === html) throw new Error('fixture pattern not found');
  return replaced;
}

/** The claude.ai copy, built from the sanitised claude.ai snapshots. */
function claudePage(): string {
  const user = once(
    claudeFixture('user-message.html'),
    /<p dir="auto"\s*>[^<]*<\/p>/,
    '<p dir="auto" data-slot=""></p>',
  );
  const reply = once(
    claudeFixture('reply.html'),
    /<ul dir="ltr">[\s\S]*?<\/ul>/,
    '<p dir="ltr" data-slot=""></p>',
  );
  // The edit box: its hidden size mirror is emptied (it held the captured
  // message).
  const edit = once(
    claudeFixture('edit-box.html'),
    /(<div aria-hidden="true" dir="auto" data-find-omitted=""[^>]*>)[\s\S]*?(<\/div>)/,
    '$1$2',
  );
  const doc = once(
    once(
      claudeFixture('doc-panel.html'),
      /<div contenteditable="true"/,
      '<div id="doc-editor" contenteditable="true"',
    ),
    /<p data-bid="p1">[^<]*<\/p>/,
    '<p data-bid="p1" id="doc-text"></p>',
  );
  // The conversation list scrolls in its own box, as claude.ai's sidebar
  // does, so a long run's many chats never push the thread off screen.
  return `<!doctype html><html><head><meta charset="utf-8"><title>Claude</title></head><body>
<nav id="sidebar"><a href="/new" id="new-chat">New chat</a><div id="rename"><input id="rename-input" aria-label="Chat name"><button id="rename-save" type="button">Rename</button></div><div id="convs" style="max-height:96px;overflow:auto"></div><ul id="rows" style="position:fixed;top:0;right:0;width:220px;max-height:96px;overflow:auto"></ul></nav>
<div id="header" style="position:fixed;top:100px;right:0;width:220px"></div>
<div id="attach" style="position:fixed;top:160px;right:0;width:220px"><input type="file" id="upload" multiple aria-label="Attach files"><div id="uploads" role="status"></div></div>
<main id="thread"></main>
<aside id="doc">${doc}</aside>
<template id="tpl-user">${user}</template>
<template id="tpl-reply">${reply}</template>
<template id="tpl-edit">${edit}</template>
${claudeFixture('composer.html')}
<script nonce="${NONCE}">${claudePageScript()}</script>
</body></html>`;
}

/**
 * The gemini.google.com copy in the redesigned layout the live site serves
 * since 27 Dec 2026 (structure from the live test profile; the 6 Dec
 * layout is covered by the adapter's unit tests): a Lexical composer in a
 * form with separate Send and Stop buttons, sections with test IDs, a
 * textarea edit form, sidebar rows directly in bard-sidenav.
 */
function geminiPage(): string {
  const user =
    '<section aria-label="You said" data-test-id="user-query"><div data-testid="user-prompt-bubble" dir="ltr"><div data-testid="user-prompt-content"><p dir="ltr" data-slot=""></p></div></div><div data-testid="user-turn-actions"><button aria-label="Copy prompt" type="button" data-testid="user-turn-copy-button">copy</button><button aria-label="Edit prompt" type="button" data-testid="user-turn-edit-button" data-turn-focus-target="user-edit">edit</button></div></section>';
  const reply =
    '<section aria-label="Gemini said" data-test-id="model-response" data-turn-status="streaming"><div data-model-response-turn-id="r_e2e" data-inline-copy-host=""><div><div data-inline-copy-host=""><p dir="ltr" data-slot=""></p></div></div></div><div aria-label="Response actions" data-testid="chat-response-action-bar" role="toolbar"><button aria-label="Redo" type="button" data-testid="response-regenerate-button">redo</button><button aria-label="Copy" type="button" data-testid="response-copy-button">copy</button></div></section>';
  const edit =
    '<section aria-label="You said" data-test-id="user-query"><div data-testid="user-turn-edit-form"><div data-filled="" data-focused=""><label id="edit-label" for="edit-box"></label><textarea data-testid="user-turn-edit-textarea" dir="ltr" enterkeyhint="send" aria-label="Edit prompt" id="edit-box" rows="2"></textarea></div><div><button type="button" data-testid="user-turn-edit-cancel"><span>Cancel</span></button><button type="button" data-testid="user-turn-edit-submit"><span>Update</span></button></div></div></section>';
  const composer =
    '<form class="composer-form" id="composer"><span aria-atomic="true" aria-live="polite"></span><div><div data-dark="" class="x-default-marker"><div aria-label="Enter a prompt" aria-multiline="true" aria-placeholder="Ask Gemini" contenteditable="true" data-test-id="prompt-input" enterkeyhint="send" role="textbox" tabindex="0" translate="no" data-lexical-editor="true"><p><br></p></div></div></div><div id="composer-actions"><button aria-label="Mode" type="button" data-test-id="bard-mode-menu-button" aria-haspopup="menu" aria-expanded="false" id="mode-menu"><span>Auto</span></button><button aria-label="Send message" type="submit" data-test-id="send-button"><span aria-hidden="true">send</span></button></div></form>';
  return `<!doctype html><html><head><meta charset="utf-8"><title>Gemini</title></head><body>
<side-navigation-v2></side-navigation-v2>
<bard-sidenav style="position:fixed;top:0;right:0;width:1px;height:1px;overflow:hidden"><nav aria-label="Chats" id="recent"></nav></bard-sidenav>
<nav id="sidebar"><a href="/app" id="new-chat">New chat</a><div id="rename"><input id="rename-input" aria-label="Chat name"><button id="rename-save" type="button">Rename</button></div></nav>
<main id="thread"></main>
<aside id="canvas"><section data-test-id="model-response" data-turn-status="settled"><div data-model-response-turn-id="r_canvas"><div id="canvas-editor" contenteditable="true"></div></div></section></aside>
<template id="tpl-user">${user}</template>
<template id="tpl-reply">${reply}</template>
<template id="tpl-edit">${edit}</template>
${composer}
<script nonce="${NONCE}">${geminiPageScript()}</script>
</body></html>`;
}

/** The send path on the Gemini copy (owner's capture, 26 Dec 2026). */
export const GEMINI_STREAM_PATH = '/v1/executeGraphqlStream';
/** Gemini's GraphQL query path (GET reads, the POST rename). */
export const GEMINI_QUERY_PATH =
  '/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery';
/** The copy's logging host (a Gemini background write). */
export const GEMINI_LOG_HOST = 'play.google.com';
/** The project website (GitHub Pages): the real docs/ files, served locally. */
export const DASHBOARD_HOST = 'elimukiazolu.github.io';
/** ChatGPT's file storage host (signed upload URLs), served locally. */
export const UPLOAD_HOST = 'files.oaiusercontent.com';
const DOCS = new URL('../../../../docs/', import.meta.url);
const DOC_TYPES: Readonly<Record<string, string>> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  woff2: 'font/woff2',
  txt: 'text/plain; charset=utf-8',
};
/** Another page on the website's origin, outside the dashboard's path. */
export const DASHBOARD_PROBE_PATH = '/Other/probe.html';
const PROBE_PAGE =
  '<!doctype html><html><head><meta charset="utf-8"><title>Probe</title></head><body><p>Same origin, another page.</p></body></html>';

/** A docs/ file for a /PromptVeil/ path, or null (no such file). */
function docFile(path: string): { type: string; body: Buffer } | null {
  const name = new URL(path, `https://${DASHBOARD_HOST}`).pathname.replace(
    /^\/PromptVeil\//,
    '',
  );
  if (!/^(?:[\w-]+\/)?[\w.-]+$/.test(name) || name.includes('..')) return null;
  const type = DOC_TYPES[name.split('.').pop() ?? ''];
  if (type === undefined) return null;
  try {
    return { type, body: readFileSync(new URL(name, DOCS)) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** The send requests of a channel form: each message's variablesJson request. */
function graphqlRequests(body: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const [key, value] of new URLSearchParams(body)) {
    if (!/^req\d+___data__$/.test(key)) continue;
    try {
      const data = JSON.parse(value) as {
        start?: { variablesJson?: unknown };
      };
      const variables = data.start?.variablesJson;
      if (typeof variables !== 'string') continue;
      const parsed = JSON.parse(variables) as {
        input?: { request?: Record<string, unknown> };
      };
      if (parsed.input?.request?.query !== undefined) {
        out.push(parsed.input.request);
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return out;
}

/** The prompt of a send body: input.request.query.text ("" for none). */
export function graphqlPrompt(body: string): string {
  const request = graphqlRequests(body).at(-1);
  const query = request?.query as { text?: unknown } | undefined;
  return typeof query?.text === 'string' ? query.text : '';
}

/** The conversation of a send body ("c_<hex>" without "c_"), or "". */
function graphqlConversation(body: string): string {
  const request = graphqlRequests(body).at(-1);
  const ids = request?.identifiers as { conversationId?: unknown } | undefined;
  const id = ids?.conversationId;
  return typeof id === 'string' ? id.replace(/^c_/, '') : '';
}

/** True for a channel form that is a send (a query in variablesJson). */
export function isGraphqlSend(body: string): boolean {
  return graphqlRequests(body).length > 0;
}

const OTHER_PAGE =
  '<!doctype html><html><head><meta charset="utf-8"><title>Elsewhere</title></head><body><p>Another site.</p></body></html>';

/** The page with the redefining start-up script first in its head. */
function withRedefiningBoot(html: string): string {
  return once(
    html,
    /<head>/,
    `<head><script nonce="${NONCE}">${redefineBootScript()}</script>`,
  );
}

export async function startSite(): Promise<Site> {
  const page = chatPage();
  const claude = claudePage();
  const gemini = geminiPage();
  const redefiningGemini = withRedefiningBoot(gemini);
  const redefiningPage = withRedefiningBoot(page);
  const redefiningClaude = withRedefiningBoot(claude);
  const redefines = (path: string): boolean =>
    new URL(path, 'https://copy.test').search === `?${REDEFINE_QUERY}`;
  const { key, cert } = selfSignedCertificate([
    SITE_HOST,
    OTHER_HOST,
    CLAUDE_HOST,
    GEMINI_HOST,
    GEMINI_API_HOST,
    GEMINI_LOG_HOST,
    DASHBOARD_HOST,
    UPLOAD_HOST,
  ]);
  const conversations = new Map<string, StoredMessage[]>();
  const requests: RecordedRequest[] = [];
  const uploads: StoredUpload[] = [];
  /** The check the next requests are filed under. */
  const filed = { check: '' };
  const prompts: string[] = [];
  let handler: ReplyHandler | null = null;
  let titleHandler: TitleHandler | null = null;
  const titles = new Map<string, StoredTitle>();
  /** A new chat's title, from its first prompt. */
  const entitle = (host: string, id: string, prompt: string): void => {
    if (titles.has(id)) return;
    titles.set(id, {
      host,
      title: titleHandler?.(prompt) ?? defaultTitle(prompt),
    });
  };
  /** A rename's new title, when the body is the JSON the site expects. */
  const renamed = (id: string, body: string, field: string): void => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch (error) {
      // Not the site's shape: the title stays.
      if (error instanceof SyntaxError) return;
      throw error;
    }
    const title: unknown =
      typeof parsed === 'object' && parsed !== null
        ? Reflect.get(parsed, field)
        : undefined;
    const host = titles.get(id)?.host;
    if (typeof title === 'string' && host !== undefined) {
      titles.set(id, { host, title });
    }
  };
  /** Gemini's rename: {querySignature, variables: {conversationId, title}}. */
  const renamedGemini = (body: string): void => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch (error) {
      if (error instanceof SyntaxError) return;
      throw error;
    }
    const variables =
      typeof parsed === 'object' && parsed !== null
        ? (Reflect.get(parsed, 'variables') as unknown)
        : undefined;
    if (typeof variables !== 'object' || variables === null) return;
    const id: unknown = Reflect.get(variables, 'conversationId');
    const title: unknown = Reflect.get(variables, 'title');
    if (typeof id !== 'string' || typeof title !== 'string') return;
    const chat = id.replace(/^c_/, '');
    if (titles.get(chat)?.host === GEMINI_HOST) {
      titles.set(chat, { host: GEMINI_HOST, title });
    }
  };
  const titleList = (host: string): { id: string; title: string }[] =>
    [...titles.entries()]
      .filter(([, stored]) => stored.host === host)
      .map(([id, stored]) => ({ id, title: stored.title }));

  const server: Server = createServer({ key, cert }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    const respond = async (): Promise<void> => {
      const host = (req.headers.host ?? '').replace(/:\d+$/, '');
      const raw = Buffer.concat(chunks);
      const body = raw.toString('utf8');
      const method = req.method ?? 'GET';
      const path = req.url ?? '/';
      requests.push({
        host,
        method,
        url: path,
        body,
        at: Date.now(),
        check: filed.check,
      });
      const json = (value: unknown): void => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      if (host === DASHBOARD_HOST) {
        if (path === DASHBOARD_PROBE_PATH) {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(PROBE_PAGE);
          return;
        }
        const file = docFile(
          path === '/PromptVeil/' ? '/PromptVeil/index.html' : path,
        );
        if (file === null) {
          res.writeHead(404, { 'content-type': 'text/plain' });
          res.end('not found');
          return;
        }
        res.writeHead(200, { 'content-type': file.type });
        res.end(file.body);
        return;
      }
      if (host === OTHER_HOST) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(OTHER_PAGE);
        return;
      }
      if (host === GEMINI_LOG_HOST) {
        res.writeHead(204, {
          'access-control-allow-origin': `https://${GEMINI_HOST}`,
        });
        res.end();
        return;
      }
      if (host === GEMINI_API_HOST) {
        // Cross-origin from the page: answered with CORS headers.
        const cors = {
          'access-control-allow-origin': `https://${GEMINI_HOST}`,
          'access-control-allow-headers': 'content-type',
          'access-control-allow-methods': 'POST',
        };
        if (method === 'OPTIONS') {
          res.writeHead(204, cors);
          res.end();
          return;
        }
        const url = new URL(path, `https://${GEMINI_API_HOST}`);
        if (method === 'POST' && url.pathname === GEMINI_STREAM_PATH) {
          res.writeHead(200, { 'content-type': 'application/json', ...cors });
          if (!isGraphqlSend(body)) {
            // Other traffic on the path (the Authorization POST and more).
            res.end(JSON.stringify({ ok: true }));
            return;
          }
          const prompt = graphqlPrompt(body);
          prompts.push(prompt);
          const id =
            graphqlConversation(body) || randomBytes(8).toString('hex');
          const messages = conversations.get(id) ?? [];
          const reply = (await handler?.(prompt)) ?? defaultReply(prompt);
          messages.push(
            { role: 'user', text: prompt },
            { role: 'assistant', text: reply.text },
          );
          conversations.set(id, messages);
          entitle(GEMINI_HOST, id, prompt);
          res.end(JSON.stringify({ conversation: id }));
          return;
        }
        res.writeHead(404, cors);
        res.end();
        return;
      }
      if (host === GEMINI_HOST) {
        const url = new URL(path, `https://${GEMINI_HOST}`);
        if (url.pathname === '/api/e2e/list') {
          json(
            [...conversations.keys()].filter((id) => /^[0-9a-f]{16}$/.test(id)),
          );
          return;
        }
        const stored = /^\/api\/e2e\/conv\/([0-9a-f]{16})$/.exec(url.pathname);
        if (stored?.[1]) {
          json(conversations.get(stored[1]) ?? []);
          return;
        }
        if (url.pathname === GEMINI_QUERY_PATH) {
          if (method === 'GET') {
            json(titleList(GEMINI_HOST));
            return;
          }
          renamedGemini(body);
          json({ ok: true });
          return;
        }
        if (url.pathname.startsWith('/_/')) {
          json({ ok: true });
          return;
        }
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': `script-src 'nonce-${NONCE}' 'strict-dynamic'; object-src 'none'; base-uri 'none'`,
        });
        res.end(redefines(path) ? redefiningGemini : gemini);
        return;
      }
      if (host === UPLOAD_HOST) {
        // ChatGPT's signed storage URLs: CORS from the page, the PUT of
        // the file's bytes.
        const cors = {
          'access-control-allow-origin': `https://${SITE_HOST}`,
          'access-control-allow-methods': 'PUT',
          'access-control-allow-headers': '*',
        };
        const pathname = new URL(path, `https://${UPLOAD_HOST}`).pathname;
        if (method === 'OPTIONS') {
          res.writeHead(204, cors);
          res.end();
          return;
        }
        if (method === 'PUT' && /^\/files\/[^/]+\/raw$/.test(pathname)) {
          uploads.push({ host, path: pathname, size: raw.length });
          res.writeHead(201, cors);
          res.end();
          return;
        }
        res.writeHead(404, cors);
        res.end();
        return;
      }
      if (host === CLAUDE_HOST) {
        const url = new URL(path, `https://${CLAUDE_HOST}`);
        if (
          method === 'POST' &&
          /\/api\/organizations\/[^/]+\/upload$/.test(url.pathname)
        ) {
          uploads.push({ host, path: url.pathname, size: raw.length });
          json({ file_uuid: randomUUID() });
          return;
        }
        if (url.pathname === '/api/e2e/list') {
          json([...conversations.keys()]);
          return;
        }
        const stored = /^\/api\/e2e\/conv\/([0-9a-f-]+)$/.exec(url.pathname);
        if (stored?.[1]) {
          json(conversations.get(stored[1]) ?? []);
          return;
        }
        const completion =
          /^\/api\/organizations\/[^/]+\/chat_conversations\/([0-9a-f-]+)\/completion$/.exec(
            url.pathname,
          );
        if (method === 'POST' && completion?.[1]) {
          const { prompt } = JSON.parse(body) as { prompt: string };
          prompts.push(prompt);
          const id = completion[1];
          const messages = conversations.get(id) ?? [];
          const reply = (await handler?.(prompt)) ?? defaultReply(prompt);
          messages.push(
            { role: 'user', text: prompt },
            {
              role: 'assistant',
              text: reply.text,
              ...(reply.memory === undefined ? {} : { memory: reply.memory }),
              ...(reply.draft === undefined ? {} : { draft: reply.draft }),
            },
          );
          conversations.set(id, messages);
          entitle(CLAUDE_HOST, id, prompt);
          json({ ok: true });
          return;
        }
        if (url.pathname === '/api/e2e/titles') {
          json(titleList(CLAUDE_HOST));
          return;
        }
        // Renames: PUT …/chat_conversations/<id> {name} (live, P8.4).
        const rename =
          /^\/api\/organizations\/[^/]+\/chat_conversations\/([0-9a-f-]{36})$/.exec(
            url.pathname,
          );
        if (method === 'PUT' && rename?.[1]) {
          renamed(rename[1], body, 'name');
          json({ ok: true });
          return;
        }
        if (url.pathname.startsWith('/api/')) {
          json({ ok: true });
          return;
        }
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': `script-src 'nonce-${NONCE}' 'strict-dynamic'; object-src 'none'; base-uri 'none'`,
        });
        res.end(redefines(path) ? redefiningClaude : claude);
        return;
      }
      const url = new URL(path, `https://${SITE_HOST}`);
      if (url.pathname === '/api/list') {
        json([...conversations.keys()]);
        return;
      }
      const conv = /^\/api\/conv\/([A-Za-z0-9-]+)$/.exec(url.pathname);
      if (conv?.[1]) {
        json(conversations.get(conv[1]) ?? []);
        return;
      }
      if (method === 'POST' && url.pathname === '/backend-api/files') {
        const id = randomUUID();
        json({
          file_id: id,
          upload_url: `https://${UPLOAD_HOST}/files/${id}/raw?sig=e2e`,
        });
        return;
      }
      if (
        method === 'POST' &&
        url.pathname === '/backend-api/files/process_upload_stream'
      ) {
        json({ status: 'success' });
        return;
      }
      if (method === 'POST' && url.pathname === '/backend-api/f/conversation') {
        const request = JSON.parse(body) as {
          conversation_id: string | null;
          messages: { content: { parts: string[] } }[];
        };
        const text = request.messages[0]?.content.parts[0] ?? '';
        prompts.push(text);
        const id = request.conversation_id ?? randomUUID();
        const messages = conversations.get(id) ?? [];
        const reply = (await handler?.(text)) ?? defaultReply(text);
        messages.push({ role: 'user', text }, { role: 'assistant', ...reply });
        conversations.set(id, messages);
        entitle(SITE_HOST, id, text);
        json({ conversation_id: id });
        return;
      }
      if (url.pathname === '/api/titles') {
        json(titleList(SITE_HOST));
        return;
      }
      // Renames: POST /backend-api/conversation/id/<id>/rename {title}
      // (live, P8.4).
      const rename =
        /^\/backend-api\/conversation\/id\/([A-Za-z0-9-]+)\/rename$/.exec(
          url.pathname,
        );
      if (method === 'POST' && rename?.[1]) {
        renamed(rename[1], body, 'title');
        json({ ok: true });
        return;
      }
      if (url.pathname.startsWith('/backend-api/')) {
        json({ ok: true });
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': `script-src 'nonce-${NONCE}' 'strict-dynamic'; object-src 'none'; base-uri 'none'`,
      });
      res.end(redefines(path) ? redefiningPage : page);
    };
    req.on('end', () => {
      // A handler's rejection stops the run, as a thrown error did.
      void respond();
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    port,
    requests,
    get currentCheck() {
      return filed.check;
    },
    set currentCheck(check: string) {
      filed.check = check;
    },
    prompts,
    uploads,
    replyWith(next) {
      handler = next;
    },
    titleWith(next) {
      titleHandler = next;
    },
    titles,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}
