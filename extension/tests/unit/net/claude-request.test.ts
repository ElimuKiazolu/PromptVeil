import { describe, expect, it } from 'vitest';
import { claudeNetRules } from '@/src/adapters/claude.ts';
import { requestTexts, type DescribedRequest } from '@/src/net/request.ts';

const PROMPT = 'Write a note to sam_lee@example.org about the rota.';
const COMPLETION =
  '/api/organizations/0e8c0b7e-0000-4000-8000-000000000001/chat_conversations/7d2f4a10-0000-4000-8000-000000000002/completion';

/**
 * A completion body in the shape of the owner's capture (13 Dec 2026):
 * the prompt beside settings, IDs and tool definitions. Values are made up.
 */
function completion(over: Record<string, unknown> = {}): DescribedRequest {
  const body = {
    prompt: PROMPT,
    parent_message_uuid: '00000000-0000-4000-8000-000000000000',
    timezone: 'Europe/London',
    locale: 'en-GB',
    model: 'model-name',
    effort: 'normal',
    thinking_mode: 'auto',
    turn_message_uuids: {
      human_message_uuid: 'a',
      assistant_message_uuid: 'b',
    },
    attachments: [],
    files: [],
    sync_sources: [],
    completion_request_id: 'c1d2e3f4',
    rendering_mode: 'messages',
    create_conversation_params: { name: '', model: 'model-name' },
    tools: [
      {
        name: 'web_search',
        description:
          'Search the web. Ask Jordan Pierce at Northwind Analytics, ops@example.net, or call 07400 123456 for access.',
        input_schema: { type: 'object', properties: {} },
      },
    ],
    ...over,
  };
  return {
    url: new URL(`https://claude.ai${COMPLETION}`),
    method: 'POST',
    body: {
      texts: [JSON.stringify(body)],
      skipped: null,
      encoding: null,
      form: false,
    },
  };
}

const knows = (text: string) => ({
  isPrompt: (candidate: string) => candidate === text,
  isLatest: (candidate: string) => candidate === text,
  learned: null,
});

describe('claude.ai completion requests as the net reads them', () => {
  it('gives tier 1 and the full check only the prompt, never tool descriptions', () => {
    const { write, all } = requestTexts(
      completion(),
      claudeNetRules,
      knows(PROMPT),
    );
    expect(write?.surface).toBe('message');
    expect(write?.user).toEqual([PROMPT]);
    expect(write?.full).toEqual([PROMPT]);
    expect(write?.promptField).toEqual({
      path: 'prompt',
      by: 'match',
      latest: 'prompt',
    });
    // Tier 2 still compares every string of the body.
    expect(all.some((text) => text.includes('Northwind Analytics'))).toBe(true);
    expect(write?.fields).toContain('tools');
  });

  it('reads the prompt by its configured path when the tab did not send it', () => {
    const { write } = requestTexts(completion(), claudeNetRules);
    expect(write?.user).toEqual([PROMPT]);
    expect(write?.promptField?.by).toBe('configured');
  });

  it('checks attachment text in full too', () => {
    const extracted = 'Notes for Priya Venkataraman, phone 07400 123456.';
    const { write } = requestTexts(
      completion({
        attachments: [{ file_name: 'notes.txt', extracted_content: extracted }],
      }),
      claudeNetRules,
      knows(PROMPT),
    );
    expect(write?.full).toEqual(expect.arrayContaining([PROMPT, extracted]));
    expect(write?.full).not.toContain('web_search');
  });

  it('reads a prompt of another shape (blocks) under its path', () => {
    const { write } = requestTexts(
      completion({ prompt: [{ type: 'text', text: PROMPT }] }),
      claudeNetRules,
    );
    expect(write?.full).toContain(PROMPT);
  });
});
