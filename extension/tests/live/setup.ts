/**
 * npm run live:setup: opens Chrome plainly on the dedicated profile (owner,
 * P8.6): no automation flags, no pipe and no debugging connection, so the
 * sites see a normal browser for signing in. The owner loads the devlogs
 * build unpacked and signs in by hand; `npm run live:verify` checks it
 * afterwards (close this window first).
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { findChrome } from '../e2e/support/browser.ts';
import { DEVLOGS_DIR, PROFILE_DIR, SITE_URLS } from './config.ts';

mkdirSync(PROFILE_DIR, { recursive: true });
const chrome = spawn(
  findChrome(),
  [
    `--user-data-dir=${PROFILE_DIR}`,
    'chrome://extensions',
    SITE_URLS.claude,
    SITE_URLS.chatgpt,
    SITE_URLS.gemini,
  ],
  { detached: true, stdio: 'ignore' },
);
chrome.unref();

console.info(`Chrome opened on the dedicated profile (${PROFILE_DIR}).

1. chrome://extensions: turn on Developer mode, "Load unpacked", pick
   ${DEVLOGS_DIR}
2. Sign in to claude.ai, chatgpt.com and gemini.google.com in their tabs.
3. Memory (for the whole-name and memory-line checks), where the plan offers it:
   - claude.ai: Settings > Capabilities > Memory (search and reference past chats; generate memory from chat history)
   - chatgpt.com: Settings > Personalization > Memory (reference saved memories; reference chat history)
   - Gemini: not needed by the checks.
4. Close this Chrome window, then run: npm run live:verify
`);
