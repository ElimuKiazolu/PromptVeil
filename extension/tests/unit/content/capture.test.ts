import { describe, expect, it } from 'vitest';
import { capturePage, urlShape } from '@/src/content/capture.ts';

// A made-up email draft card (fictional name, reserved-domain address).
const CARD = `
<div class="msg">
  <div class="draft-card" data-testid="email-draft">
    <div class="head"><span>Subject:</span> Lunch with Dana Whitfield on 14 March</div>
    <div class="to">To: dana.whitfield@example.com, robin@realmail.net</div>
    <div class="body">Hi Dana, see you at noon. Call 0161 496 0123.</div>
    <div class="actions">
      <button aria-label="Copy">c</button>
      <a href="/people/dana">Dana Whitfield</a>
      <a href="https://mail.google.com/mail/?view=cm&to=dana.whitfield%40example.com&su=Lunch&body=Hi" target="_blank">Send via Gmail</a>
    </div>
  </div>
</div>`;

describe('the structure capture', () => {
  it('outlines a card around Send via Gmail without its text', () => {
    const parsed = new DOMParser().parseFromString(
      `${CARD}<iframe src="https://frames.example.org/r/9f8e7d6c5b4a39281706f5e4d3c2b1a0?x=1"></iframe>`,
      'text/html',
    );
    document.body.replaceChildren(
      ...Array.from(parsed.body.childNodes, (node) =>
        document.importNode(node, true),
      ),
    );
    const page = capturePage(document);
    expect(page.cards).toHaveLength(1);
    const json = JSON.stringify(page);
    for (const secret of [
      'Dana',
      'Whitfield',
      'example.com',
      'realmail',
      '0161',
      'Lunch',
      'noon',
      '14 March',
    ]) {
      expect(json).not.toContain(secret);
    }
    expect(json).toContain('"label":"Copy"');
    expect(json).toContain('"label":"Send via Gmail"');
    expect(json).toContain('data-testid=email-draft');
    expect(json).toContain(
      'https://mail.google.com/mail/ keys=view,to,su,body',
    );
    expect(page.frames).toEqual(['https://frames.example.org/r/:id keys=x']);
  });

  it('keeps a URL as origin, path and query keys', () => {
    expect(
      urlShape(
        '/api/organizations/1b2c3d4e-0000-4000-8000-000000000000/chat_conversations/abc-123/completion?tree=True',
        'https://claude.ai/chat/x',
      ),
    ).toBe(
      'https://claude.ai/api/organizations/:id/chat_conversations/:id/completion keys=tree',
    );
    expect(
      urlShape(
        'mailto:dana.whitfield@example.com?subject=Hi',
        'https://a.test/',
      ),
    ).toBe('mailto: keys=subject');
  });
});
