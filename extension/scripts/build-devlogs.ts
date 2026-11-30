/**
 * A bundled development build for live checks on the real site:
 * cross-origin isolated (multi-threaded NER), the production CSP, and the
 * dev logs and dev-only helpers on, written to .output/chrome-mv3-devlogs
 * (never over .output/chrome-mv3-dev, which `npm run dev` owns). The dev
 * server's own build is not isolated, so NER runs single-threaded there.
 *
 * Usage: npm run build:devlogs, then "Load unpacked" on
 * .output/chrome-mv3-devlogs.
 */
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

// Vite reads NODE_ENV when the build starts: development keeps
// import.meta.env.DEV (dev logs, dev-only helpers) on.
process.env.NODE_ENV = 'development';
const { build } = await import('wxt');
await build({
  root: ROOT,
  mode: 'development',
  outDirTemplate: 'chrome-mv3-devlogs',
});
