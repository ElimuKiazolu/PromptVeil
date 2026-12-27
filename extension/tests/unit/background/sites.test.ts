import { describe, expect, it } from 'vitest';
import { isExtensionPage } from '@/src/background/sites.ts';

const ORIGIN = 'chrome-extension://test-id/';
const PAGES = ['/options.html'];

describe('extension page senders', () => {
  it('accepts the options page embedded and opened in a tab of its own', () => {
    expect(
      isExtensionPage({ url: `${ORIGIN}options.html` }, ORIGIN, PAGES),
    ).toBe(true);
    expect(
      isExtensionPage(
        { url: `${ORIGIN}options.html`, tab: { id: 4 }, frameId: 0 },
        ORIGIN,
        PAGES,
      ),
    ).toBe(true);
  });

  it('refuses site pages, other pages, frames and missing URLs', () => {
    expect(
      isExtensionPage(
        { url: 'https://chatgpt.com/options.html', tab: { id: 4 }, frameId: 0 },
        ORIGIN,
        PAGES,
      ),
    ).toBe(false);
    expect(isExtensionPage({ url: `${ORIGIN}popup.html` }, ORIGIN, PAGES)).toBe(
      false,
    );
    expect(
      isExtensionPage(
        { url: `${ORIGIN}options.html`, tab: { id: 4 }, frameId: 3 },
        ORIGIN,
        PAGES,
      ),
    ).toBe(false);
    expect(isExtensionPage({}, ORIGIN, PAGES)).toBe(false);
  });
});
