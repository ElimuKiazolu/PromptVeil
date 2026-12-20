import { describe, expect, it } from 'vitest';
import { chatgptNetRules } from '@/src/adapters/chatgpt.ts';
import { claudeNetRules } from '@/src/adapters/claude.ts';
import type { BodyContent } from '@/src/net/body.ts';
import { renameRequest, renamedBody } from '@/src/net/rename.ts';
import type { DescribedRequest } from '@/src/net/request.ts';

const ID = '6b22570a-8848-83e8-87e4-bbbc5d3da84d';

const body = (text: string, extra: Partial<BodyContent> = {}): BodyContent => ({
  texts: [text],
  skipped: null,
  encoding: null,
  form: false,
  ...extra,
});

const chatgpt = (
  text: string,
  { method = 'POST', path = `/backend-api/conversation/id/${ID}/rename` } = {},
  extra: Partial<BodyContent> = {},
): DescribedRequest => ({
  url: new URL(path, 'https://chatgpt.com'),
  method,
  body: body(text, extra),
});

describe('chat renames the net may rewrite (P8.4)', () => {
  it("reads ChatGPT's rename: POST …/conversation/id/<id>/rename {title}", () => {
    const rename = renameRequest(
      chatgpt(JSON.stringify({ title: 'Notes for kai@example.com' })),
      chatgptNetRules,
    );
    expect(rename).toEqual({
      field: 'title',
      conversation: ID,
      title: 'Notes for kai@example.com',
    });
    expect(rename && renamedBody(rename, 'Notes for x@example.net')).toBe(
      '{"title":"Notes for x@example.net"}',
    );
  });

  it("reads claude.ai's rename: PUT …/chat_conversations/<id> {name}", () => {
    const uuid = '562c3b6e-ed4d-3a5f-ad81-9eb2f5b4d5e2';
    expect(
      renameRequest(
        {
          url: new URL(
            `/api/organizations/org-1/chat_conversations/${uuid.toUpperCase()}`,
            'https://claude.ai',
          ),
          method: 'PUT',
          body: body(JSON.stringify({ name: 'Plan' })),
        },
        claudeNetRules,
      ),
    ).toEqual({ field: 'name', conversation: uuid, title: 'Plan' });
  });

  it('takes nothing it could not write back exactly', () => {
    for (const text of [
      '{"title": "Plan"}',
      JSON.stringify({ title: 'Plan', source: 'menu' }),
      JSON.stringify({ name: 'Plan' }),
      JSON.stringify({ title: 7 }),
      JSON.stringify(['Plan']),
      'title=Plan',
      '{"title":"Plan"',
      JSON.stringify({ title: 'x'.repeat(1_001) }),
    ]) {
      expect(renameRequest(chatgpt(text), chatgptNetRules)).toBeNull();
    }
  });

  it('takes only the pinned method, path and a plain text body', () => {
    const text = JSON.stringify({ title: 'Plan' });
    expect(
      renameRequest(chatgpt(text, { method: 'PATCH' }), chatgptNetRules),
    ).toBeNull();
    expect(
      renameRequest(
        chatgpt(text, { path: `/backend-api/conversation/${ID}` }),
        chatgptNetRules,
      ),
    ).toBeNull();
    expect(
      renameRequest(
        chatgpt(text, { path: '/backend-api/conversation/id/a%20b/rename' }),
        chatgptNetRules,
      ),
    ).toBeNull();
    expect(
      renameRequest(chatgpt(text, {}, { encoding: 'gzip' }), chatgptNetRules),
    ).toBeNull();
    expect(
      renameRequest(chatgpt(text, {}, { form: true }), chatgptNetRules),
    ).toBeNull();
  });
});
