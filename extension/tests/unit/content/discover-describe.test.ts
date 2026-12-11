import { describe, expect, it } from 'vitest';
import { describeForDiscovery, isGoogleHost } from '@/src/net/discover.ts';

describe('describeForDiscovery', () => {
  const request = (url: string, texts: string[], form = false) => ({
    url: new URL(url),
    method: 'POST',
    body: { texts, skipped: null, encoding: null, form },
  });

  it('reports path without query, body kind and the marker layer', () => {
    const report = describeForDiscovery(
      request(
        'https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=ESY5D',
        ['f.req=%70%76%6d%61%72%6b%37%51%32'],
      ),
      'xhr',
      'pvmark7Q2',
    );
    expect(report).toMatchObject({
      transport: 'xhr',
      host: 'gemini.google.com',
      path: '/_/BardChatUi/data/batchexecute',
      body: 'text',
      found: 'freq',
      field: 'f.req',
    });
  });

  it('shows path names, hides IDs', () => {
    expect(
      describeForDiscovery(
        request('https://gemini.google.com/app/589397c3009050a4', []),
        'fetch',
        null,
      )?.path,
    ).toBe('/app/:id');
  });

  it('ignores other hosts and reports none without a marker', () => {
    expect(
      describeForDiscovery(
        request('https://example.org/x', ['a']),
        'fetch',
        'pvmark7Q2',
      ),
    ).toBeNull();
    expect(
      describeForDiscovery(
        request('https://play.google.com/log', ['{"a":1}']),
        'beacon',
        null,
      )?.found,
    ).toBe('none');
    expect(isGoogleHost('accounts.google.com')).toBe(true);
    expect(isGoogleHost('google.com.example')).toBe(false);
  });
});
