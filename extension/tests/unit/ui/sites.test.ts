import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FEEDBACK_URL,
  openFeedback,
  siteList,
  sitesIn,
} from '@/src/ui/pages/sites.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the sites a build runs on', () => {
  it('reads them from the host permissions, in a fixed order', () => {
    expect(
      sitesIn({
        host_permissions: ['https://claude.ai/*', 'https://chatgpt.com/*'],
      }),
    ).toEqual(['chatgpt', 'claude']);
    expect(
      sitesIn({
        host_permissions: [
          'https://gemini.google.com/*',
          'https://claude.ai/*',
          'https://chatgpt.com/*',
        ],
      }),
    ).toEqual(['chatgpt', 'claude', 'gemini']);
    expect(sitesIn({})).toEqual([]);
    // A look-alike host is not a site.
    expect(sitesIn({ host_permissions: ['https://claude.ai.test/*'] })).toEqual(
      [],
    );
  });

  it('names them in words', () => {
    expect(siteList(['chatgpt'])).toBe('ChatGPT');
    expect(siteList(['chatgpt', 'claude'])).toBe('ChatGPT and Claude');
    expect(siteList(['chatgpt', 'claude', 'gemini'])).toBe(
      'ChatGPT, Claude and Gemini',
    );
  });

  it('sends feedback to the owner’s form only', () => {
    expect(FEEDBACK_URL).toBe('https://forms.gle/CPUmRJCjJdMHKvqR8');
  });

  it('opens the feedback form in a new tab and nothing else', () => {
    const opened: unknown[] = [];
    vi.stubGlobal('browser', {
      tabs: {
        create: (props: unknown) => {
          opened.push(props);
          return Promise.resolve({});
        },
      },
    });
    openFeedback();
    expect(opened).toEqual([{ url: 'https://forms.gle/CPUmRJCjJdMHKvqR8' }]);
  });
});
