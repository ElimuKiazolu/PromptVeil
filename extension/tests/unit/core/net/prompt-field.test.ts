import { describe, expect, it } from 'vitest';
import {
  promptKey,
  selectPromptFields,
  type PromptCandidate,
  type PromptHints,
} from '@/src/core/net/prompt-field.ts';

const PROMPT: PromptCandidate = {
  path: 'f.req:1.1',
  text: 'Plan the rota for next week.',
};
const EARLIER: PromptCandidate = {
  path: 'f.req:4.1',
  text: 'An earlier question about the warehouse rota',
};
const ANSWER: PromptCandidate = {
  path: 'f.req:4.2',
  text: 'A much longer earlier answer about the rota, with steps.',
};
const TOKEN: PromptCandidate = {
  path: 'f.req:5.1',
  text: 'rc_9f2c4e1a7b3d5e60',
};
const FIELDS = [PROMPT, EARLIER, ANSWER, TOKEN];

const hints = (over: Partial<PromptHints> = {}): PromptHints => ({
  isPrompt: () => false,
  isLatest: () => false,
  learned: null,
  configured: null,
  ...over,
});

describe('prompt keys', () => {
  it('ignore spacing, line breaks and escaping', () => {
    expect(promptKey('Plan  the\nrota ')).toBe(promptKey('Plan the rota'));
    expect(promptKey('a&#x20;b')).toBe(promptKey('a b'));
    expect(promptKey('Plan the rota')).not.toBe(promptKey('Plan the rotas'));
  });

  it('can never equal a compact form (letters and digits)', () => {
    expect(/^[\p{L}\p{N}]+$/u.test(promptKey('abc123'))).toBe(false);
  });
});

describe('selecting the prompt field', () => {
  it('takes the text sent last and reports its path as the one to learn', () => {
    const selection = selectPromptFields(
      FIELDS,
      hints({
        isPrompt: (text) => text === PROMPT.text,
        isLatest: (text) => text === PROMPT.text,
      }),
    );
    expect(selection).toEqual({
      fields: [PROMPT],
      by: 'match',
      path: 'f.req:1.1',
      latest: 'f.req:1.1',
    });
  });

  it('never lets an earlier prompt in the history hide a new one at the learned path', () => {
    // The tab sent EARLIER before; the page now sends a prompt the tab did
    // not handle at the learned path.
    const selection = selectPromptFields(
      FIELDS,
      hints({
        isPrompt: (text) => text === EARLIER.text,
        learned: 'f.req:1.1',
      }),
    );
    expect(selection.fields).toEqual([PROMPT, EARLIER]);
    expect(selection.by).toBe('match');
    // Not the text sent last: nothing to learn from it.
    expect(selection.latest).toBeNull();
  });

  it('checks the learned and configured paths without a match', () => {
    expect(selectPromptFields(FIELDS, hints({ learned: 'f.req:1.1' }))).toEqual(
      { fields: [PROMPT], by: 'learned', path: 'f.req:1.1', latest: null },
    );
    expect(
      selectPromptFields(
        FIELDS,
        hints({ learned: 'f.req:9.9', configured: ['f.req:1'] }),
      ),
    ).toEqual({
      fields: [PROMPT],
      by: 'configured',
      path: 'f.req:1.1',
      latest: null,
    });
  });

  it('falls back to the longest text, or to nothing', () => {
    expect(selectPromptFields(FIELDS, hints())).toEqual({
      fields: [ANSWER],
      by: 'longest',
      path: 'f.req:4.2',
      latest: null,
    });
    expect(
      selectPromptFields([TOKEN, { path: 'f.req:5.2', text: '   ' }], hints()),
    ).toEqual({ fields: [], by: 'none', path: null, latest: null });
  });
});
