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
import { readFields } from './protobuf.ts';
import { REDEFINE_QUERY, redefineBootScript } from './redefine-boot.ts';

export const SITE_HOST = 'chatgpt.com';
export const OTHER_HOST = 'other.test';
export const CLAUDE_HOST = 'claude.ai';
export const GEMINI_HOST = 'gemini.google.com';
/** Gemini's message host (processSession). */
export const GEMINI_API_HOST = 'geminiweb-pa.clients6.google.com';
const GEMINI_FIXTURES = new URL(
  '../../fixtures/sites/gemini/',
  import.meta.url,
);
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
}

export interface Card {
  readonly recipient: string;
  readonly text: string;
}

export interface Reply {
  readonly text: string;
  readonly card?: Card;
}

/** Builds the assistant's reply to a received prompt; null = default. */
export type ReplyHandler = (prompt: string) => Reply | null;

interface StoredMessage {
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly card?: Card;
}

export interface Site {
  readonly port: number;
  readonly requests: readonly RecordedRequest[];
  /** Message texts as the site received them, in order. */
  readonly prompts: readonly string[];
  /** Replaces the reply builder until reset with null. */
  replyWith(handler: ReplyHandler | null): void;
  close(): Promise<void>;
}

/** Default replies: echo, plus a writing card for "Draft an email to X". */
function defaultReply(prompt: string): Reply {
  const draft = /^Draft an email to (\S+@\S+?)[ ,.]/.exec(prompt);
  if (draft?.[1]) {
    return {
      text: 'Here is a draft you can edit.',
      card: {
        recipient: draft[1],
        text: 'Dear team, the plan is below. Regards',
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
<nav id="sidebar"><a href="/" id="new-chat">New chat</a><button type="button" id="new-chat-app">New chat (in app)</button><div id="rename"><input id="rename-input" aria-label="Chat name"><button id="rename-save" type="button">Rename</button></div><div id="convs"></div></nav>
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
  return `<!doctype html><html><head><meta charset="utf-8"><title>Claude</title></head><body>
<nav id="sidebar"><a href="/new" id="new-chat">New chat</a><div id="rename"><input id="rename-input" aria-label="Chat name"><button id="rename-save" type="button">Rename</button></div><div id="convs"></div></nav>
<main id="thread"></main>
<aside id="doc">${doc}</aside>
<template id="tpl-user">${user}</template>
<template id="tpl-reply">${reply}</template>
<template id="tpl-edit">${edit}</template>
${claudeFixture('composer.html')}
<script nonce="${NONCE}">${claudePageScript()}</script>
</body></html>`;
}

function geminiFixture(name: string): string {
  return readFileSync(new URL(name, GEMINI_FIXTURES), 'utf8');
}

/** The gemini.google.com copy, built from the sanitised Gemini snapshots. */
function geminiPage(): string {
  const user = once(
    once(
      geminiFixture('user-message.html'),
      /(<span class="ng-star-inserted">)[^<]*(<\/span>)/,
      '$1<span data-slot=""></span>$2',
    ),
    /(<h5[^>]*>)[^<]*(<\/h5>)/,
    '$1<span data-slot=""></span>$2',
  );
  const reply = once(
    geminiFixture('reply.html'),
    /<p dir="ltr" data-path-to-node="0">[^<]*<\/p>/,
    '<p dir="ltr" data-path-to-node="0" data-slot=""></p>',
  );
  const composer = once(
    geminiFixture('composer-with-text.html'),
    /<p>hi<\/p>/,
    '<p><br></p>',
  );
  return `<!doctype html><html><head><meta charset="utf-8"><title>Gemini</title></head><body>
<nav id="sidebar"><a href="/app" id="new-chat">New chat</a><div id="rename"><input id="rename-input" aria-label="Chat name"><button id="rename-save" type="button">Rename</button></div><div id="convs"></div></nav>
<main id="thread"></main>
<aside id="canvas"><model-response><message-content><div class="markdown markdown-main-panel" aria-busy="false"><div id="canvas-editor" contenteditable="true"></div></div></message-content></model-response></aside>
<template id="tpl-user"><user-query>${user}</user-query></template>
<template id="tpl-reply"><model-response>${reply}<button type="button" data-e2e="regenerate">Regenerate</button></model-response></template>
<template id="tpl-edit">${geminiFixture('edit-box.html')}</template>
${composer}
<script nonce="${NONCE}">${geminiPageScript()}</script>
</body></html>`;
}

/** processSession's path on the Gemini copy (live: /v1/<name>:processSession). */
export const GEMINI_SESSION_PATH = '/v1/assistant:processSession';

/**
 * The prompt message of a processSession body in WebChannel framing: the
 * last req<N>___data__ (a base64 protobuf message).
 */
function processSessionMessage(body: string): string {
  let last = -1;
  let data = '';
  for (const [key, value] of new URLSearchParams(body)) {
    const index = /^req(\d+)___data__$/.exec(key)?.[1];
    if (index !== undefined && Number(index) > last) {
      last = Number(index);
      data = value;
    }
  }
  return data;
}

/** The prompt of a processSession body: the prompt message's field 1.1. */
export function processSessionPrompt(body: string): string {
  const freq = processSessionMessage(body);
  const message = readFields(Uint8Array.from(Buffer.from(freq, 'base64')));
  const head = message.get(1)?.[0];
  const prompt = head === undefined ? undefined : readFields(head).get(1)?.[0];
  return prompt === undefined ? '' : Buffer.from(prompt).toString('utf8');
}

/** The conversation ID of a processSession body (field 2), or "". */
function processSessionConversation(body: string): string {
  const freq = processSessionMessage(body);
  const message = readFields(Uint8Array.from(Buffer.from(freq, 'base64')));
  const id = message.get(2)?.[0];
  return id === undefined ? '' : Buffer.from(id).toString('utf8');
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
  ]);
  const conversations = new Map<string, StoredMessage[]>();
  const requests: RecordedRequest[] = [];
  const prompts: string[] = [];
  let handler: ReplyHandler | null = null;

  const server: Server = createServer({ key, cert }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const host = (req.headers.host ?? '').replace(/:\d+$/, '');
      const body = Buffer.concat(chunks).toString('utf8');
      const method = req.method ?? 'GET';
      const path = req.url ?? '/';
      requests.push({ host, method, url: path, body, at: Date.now() });
      const json = (value: unknown): void => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      if (host === OTHER_HOST) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(OTHER_PAGE);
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
        if (method === 'POST' && url.pathname === GEMINI_SESSION_PATH) {
          const prompt = processSessionPrompt(body);
          prompts.push(prompt);
          const id =
            processSessionConversation(body) || randomBytes(8).toString('hex');
          const messages = conversations.get(id) ?? [];
          const reply = handler?.(prompt) ?? defaultReply(prompt);
          messages.push(
            { role: 'user', text: prompt },
            { role: 'assistant', text: reply.text },
          );
          conversations.set(id, messages);
          res.writeHead(200, { 'content-type': 'application/json', ...cors });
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
      if (host === CLAUDE_HOST) {
        const url = new URL(path, `https://${CLAUDE_HOST}`);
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
          const reply = handler?.(prompt) ?? defaultReply(prompt);
          messages.push(
            { role: 'user', text: prompt },
            { role: 'assistant', text: reply.text },
          );
          conversations.set(id, messages);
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
      if (method === 'POST' && url.pathname === '/backend-api/f/conversation') {
        const request = JSON.parse(body) as {
          conversation_id: string | null;
          messages: { content: { parts: string[] } }[];
        };
        const text = request.messages[0]?.content.parts[0] ?? '';
        prompts.push(text);
        const id = request.conversation_id ?? randomUUID();
        const messages = conversations.get(id) ?? [];
        const reply = handler?.(text) ?? defaultReply(text);
        messages.push({ role: 'user', text }, { role: 'assistant', ...reply });
        conversations.set(id, messages);
        json({ conversation_id: id });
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
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    port,
    requests,
    prompts,
    replyWith(next) {
      handler = next;
    },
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
