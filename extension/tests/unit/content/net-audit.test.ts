import { describe, expect, it } from 'vitest';
import { chatgptNetRules } from '@/src/adapters/chatgpt.ts';
import { startNetBridge } from '@/src/content/net-bridge.ts';
import { compactForm } from '@/src/core/net/compact.ts';
import { installNetGuard } from '@/src/net/guard.ts';
import type { NetAuditReport, NetReport } from '@/src/shared/net-protocol.ts';
import { documentAtStart, fakeWindow, pageScriptsMayRun } from './net-fakes.ts';

// Fictional values (reserved domain, made-up name).
const EMAIL = 'saoirse.pennington@example.org';
const PERSON = 'Saoirse Pennington';

function setUp() {
  const doc = documentAtStart();
  const env = fakeWindow();
  installNetGuard(env.win, doc, chatgptNetRules);
  const bridge = startNetBridge(doc);
  // Plain writes pass the full check here: the audit is what is tested.
  bridge.setVerifier(() =>
    Promise.resolve({ block: false, possible: 0, items: [], hashes: [] }),
  );
  pageScriptsMayRun(doc);
  const reports: NetReport[] = [];
  bridge.onReport((report) => {
    reports.push(report);
  });
  const audits = (): NetAuditReport[] =>
    reports.filter(
      (report): report is NetAuditReport => report.event === 'net.audit',
    );
  return { ...env, bridge, audits };
}

const outcome = (request: Promise<unknown>): Promise<string> =>
  request.then(
    () => 'sent',
    () => 'blocked',
  );

describe('the assisted live checks’ leak audit (development builds)', () => {
  it('reports a request carrying a run value and never blocks it', async () => {
    const { win, bridge, audits } = setUp();
    const hashes = bridge.setAudit([compactForm(EMAIL), compactForm(PERSON)]);
    expect(hashes).toHaveLength(2);
    // To another site: tier 2 does not know the value, the audit does.
    const result = await outcome(
      win.fetch('https://telemetry.example/v1/collect?x=1', {
        method: 'POST',
        body: JSON.stringify({ note: `call ${PERSON} today` }),
      }),
    );
    expect(result).toBe('sent');
    expect(audits()).toEqual([
      {
        event: 'net.audit',
        forms: [hashes[1]],
        transport: 'fetch',
        method: 'POST',
        host: 'telemetry.example',
        path: '/v1/collect',
      },
    ]);
  });

  it('reads beacons and escaped JSON, and stays quiet on clean requests', async () => {
    const { win, bridge, audits } = setUp();
    const [hash] = bridge.setAudit([compactForm(EMAIL)]);
    win.navigator.sendBeacon(
      'https://telemetry.example/log',
      // JSON text with the "@" escaped, as some clients write it.
      `{"e":"${EMAIL.replace('@', '\\u0040')}"}`,
    );
    expect(
      await outcome(
        win.fetch('https://telemetry.example/log', {
          method: 'POST',
          body: 'nothing to see',
        }),
      ),
    ).toBe('sent');
    expect(audits().map((report) => [report.transport, report.forms])).toEqual([
      ['beacon', [hash]],
    ]);
  });

  it('audits nothing a blocked request would have sent', async () => {
    const { win, bridge, audits } = setUp();
    bridge.setAudit([compactForm(EMAIL)]);
    // A message request with an unmasked email is stopped by tier 1.
    expect(
      await outcome(
        win.fetch('https://chatgpt.com/backend-api/f/conversation', {
          method: 'POST',
          body: JSON.stringify({
            messages: [{ content: { parts: [`mail ${EMAIL}`] } }],
          }),
        }),
      ),
    ).toBe('blocked');
    expect(audits()).toEqual([]);
  });

  it('replaces the set as a whole; an empty set audits nothing', async () => {
    const { win, bridge, audits } = setUp();
    bridge.setAudit([compactForm(EMAIL)]);
    bridge.setAudit([]);
    await outcome(
      win.fetch('https://telemetry.example/log', {
        method: 'POST',
        body: EMAIL,
      }),
    );
    expect(audits()).toEqual([]);
  });
});
