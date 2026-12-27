import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  installInterceptor,
  type PromptTransform,
  type SendStatus,
} from '@/src/content/interceptor.ts';
import { ReviewCancelled } from '@/src/core/review/types.ts';
import { flush, pressKey, setUp, type Harness } from './harness.ts';

describe('the interceptor with the Review panel and the pause (P9)', () => {
  let h: Harness;
  let controller: AbortController;
  let paused: boolean;
  let statuses: SendStatus['kind'][];
  let reviews: boolean[];

  beforeEach(() => {
    h = setUp();
    controller = new AbortController();
    paused = false;
    statuses = [];
    reviews = [];
  });

  afterEach(() => {
    controller.abort();
  });

  const install = (transform: PromptTransform) =>
    installInterceptor({
      adapter: h.adapter,
      transform: (text, request) => {
        reviews.push(request.review);
        return transform(text, request);
      },
      signal: controller.signal,
      isContextValid: () => true,
      onOrphaned: () => undefined,
      isNetReady: () => true,
      isPaused: () => paused,
      onStatus: (status) => statuses.push(status.kind),
    });

  it('sends nothing and keeps the prompt when the user cancels the panel', async () => {
    install(() => Promise.reject(new ReviewCancelled()));
    h.editor.textContent = 'Write to someone';
    pressKey(h.editor, { key: 'Enter' });
    await flush();
    expect(h.siteSends).toEqual([]);
    expect(h.editor.textContent).toBe('Write to someone');
    expect(statuses).toEqual(['checking', 'cancelled']);
  });

  it('starts a send with the panel from the mark or the shortcut', async () => {
    const interceptor = install((text) => text.toUpperCase());
    h.editor.textContent = 'hello';
    const composer = h.adapter.getMainComposer();
    if (composer === null) throw new Error('no composer');
    expect(interceptor.reviewSend(composer)).toBe(true);
    await flush();
    expect(reviews).toEqual([true]);
    expect(h.siteSends).toEqual(['HELLO']);
    expect(statuses).toEqual(['checking', 'sent']);
  });

  it('does not start a review of an empty prompt', () => {
    const interceptor = install((text) => text);
    h.editor.textContent = '  ';
    const composer = h.adapter.getMainComposer();
    if (composer === null) throw new Error('no composer');
    expect(interceptor.reviewSend(composer)).toBe(false);
  });

  it('lets the site send as typed while paused', async () => {
    paused = true;
    install((text) => text.toUpperCase());
    h.editor.textContent = 'hello';
    const event = pressKey(h.editor, { key: 'Enter' });
    expect(event.defaultPrevented).toBe(false);
    await flush();
    expect(reviews).toEqual([]);
  });

  it('reports a blocked send', async () => {
    install(() => Promise.reject(new Error('boom')));
    h.editor.textContent = 'hello';
    pressKey(h.editor, { key: 'Enter' });
    await flush();
    expect(statuses).toEqual(['checking', 'blocked']);
  });
});
