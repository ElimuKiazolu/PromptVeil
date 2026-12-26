/**
 * Where the live harness keeps things. The dedicated profile and the run
 * reports are local only (git-ignored); a local `live.json` in the profile
 * folder may point the reports elsewhere ({"reportsDir": "<absolute path>"}).
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));

export const EXTENSION_ROOT = at('../../');
/** The dedicated Chrome profile (never the default one). */
export const PROFILE_DIR = at('../../.live-profile');
/** The build the profile loads unpacked (npm run build:devlogs). */
export const DEVLOGS_DIR = at('../../.output/chrome-mv3-devlogs');
const CONFIG_FILE = at('../../.live-profile/live.json');
const DEFAULT_REPORTS = at('../../.live-runs');

export interface LiveConfig {
  readonly reportsDir: string;
}

export function readConfig(): LiveConfig {
  if (!existsSync(CONFIG_FILE)) return { reportsDir: DEFAULT_REPORTS };
  const parsed = JSON.parse(readFileSync(CONFIG_FILE, 'utf8')) as {
    reportsDir?: unknown;
  };
  return {
    reportsDir:
      typeof parsed.reportsDir === 'string' && parsed.reportsDir !== ''
        ? parsed.reportsDir
        : DEFAULT_REPORTS,
  };
}

export const SITE_URLS = {
  chatgpt: 'https://chatgpt.com/',
  claude: 'https://claude.ai/new',
  gemini: 'https://gemini.google.com/app',
} as const;
