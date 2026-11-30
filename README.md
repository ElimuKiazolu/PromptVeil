# PromptVeil

PromptVeil is a Chrome and Edge extension that protects personal data in prompts sent to AI chatbots on chatgpt.com, gemini.google.com and claude.ai. Before a prompt is sent, it finds items such as names, email addresses, phone numbers and ID numbers, and replaces each one with a realistic stand-in in the same format. When the reply comes back, it restores the real values so the conversation still reads naturally. Everything runs on your device, and nothing is sent anywhere else.

**Status:** early development.

## Build and run

Requires Node.js 24.

```sh
cd extension
npm ci
npm run models:fetch   # once: the on-device NER model, from its GitHub release, checked against pinned SHA-256
npm run dev
```

`npm run dev` builds the extension into `.output/chrome-mv3-dev` and rebuilds on every change. It does not open a browser. Load the extension once:

1. Open `chrome://extensions` (or `edge://extensions`) and turn on Developer mode.
2. Choose "Load unpacked" and select `extension/.output/chrome-mv3-dev`.

Every build needs the model files (`npm run models:fetch`); a build without them fails. Under `npm run dev` the model runs single-threaded; `npm run build:devlogs` makes a bundled, cross-origin isolated build with the development logs in `.output/chrome-mv3-devlogs`, for checks on the real site.

Run the tests with `npm test`. The browser checks (`npm run e2e`) run the built extension in headless Chrome against a local copy of chatgpt.com; see `extension/tests/e2e/README.md`.

### NER benchmark (development only)

The NER timing page is only in separate benchmark builds, never in `npm run dev` or production builds (development builds have a simpler NER test page, `ner-test.html`):

```sh
cd extension
npm run bench:build         # cross-origin isolated (multi-thread available) → .output/chrome-mv3-bench
npm run bench:build:nocoi   # not isolated → .output/chrome-mv3-bench-nocoi
```

Load the build folder unpacked, disable any other PromptVeil copy while benchmarking, and open `chrome-extension://<extension id>/bench.html`. Each button runs one configuration, either through the offscreen document or in a worker started by the page.

## Repository layout

- `extension/` – the extension (WXT, TypeScript, React, Tailwind)
  - `entrypoints/` – background worker, popup and one content script per site
  - `src/` – adapters, core logic, in-page UI and shared code
  - `tests/` – unit and end-to-end tests and fixtures
  - `scripts/` – build-time scripts
- `ml/`, `eval/` – model training and evaluation work
