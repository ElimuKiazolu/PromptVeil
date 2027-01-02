# Browser checks

End-to-end checks of the built extension in headless Chrome against a local
copy of chatgpt.com. They never contact the real site: `chatgpt.com` and
`other.test` are mapped to a server on 127.0.0.1 inside the browser only.

## Run

```sh
npm run e2e                      # build, then every check in order
npm run e2e -- --shuffle 7       # every check in a seeded random order
npm run e2e -- --only refresh,card-email
npm run e2e -- --no-build        # reuse the last e2e build
npm run e2e -- --list            # print the checks
npm run e2e:build                # build only
```

Needs Google Chrome (any recent stable version). The harness looks in the
usual install locations; set `CHROME_PATH` to use another binary. The exit
code is 0 only when every check passed. A full run takes about 10–15 minutes
on a slow laptop (the timing checks make 45 sends).

## What it does

- `build.ts` makes a development build (dev logs on) in
  `.output/chrome-mv3-e2e`. It never writes to `.output/chrome-mv3-dev`,
  which is the build loaded for live testing.
- `support/site.ts` serves the copy over HTTPS with a certificate created in
  memory for each run (`support/cert.ts`): the sanitised ChatGPT fixtures
  from `tests/fixtures/sites/chatgpt`, a nonce-only CSP like ChatGPT's,
  conversations stored on the server, a conversation ID shown in the URL
  0.8 s after the first send, and replies that echo the prompt. Replies to
  "Draft an email to …" carry an editable writing card that saves like
  ChatGPT does (POST …/writing-blocks, `\@` escapes, `&#x20;` between
  digits). Every request is recorded.
  It also serves the project website (the real `docs/` files) on
  elimukiazolu.github.io/PromptVeil/ for the dashboard checks
  (`checks/dashboard.ts`), and a probe page on the same origin outside it.
  A reply handler may answer asynchronously (the request waits for it).
  The ChatGPT and claude.ai copies have a file input (#upload) and upload
  as the sites do (ChatGPT: file details, the bytes by XHR PUT to a signed
  storage URL on files.oaiusercontent.com, then processing; claude.ai: the
  file as form data, a provisional shape until captured live); the upload
  guard's checks are in `checks/uploads.ts`.
- `support/page.ts` is the copy's page script (served from the function's
  source).
- `support/browser.ts` starts Chrome with the extension, collects every
  console line of the pages and the service worker, and drives tabs with the
  keyboard and mouse.
- `checks/` holds the checks. Each one opens its own tabs, starts its own
  conversations and uses its own values, and puts back any global state it
  changes, so they pass in any order. The audit always runs last: no real
  value may appear in any request the site received (decoded, unescaped,
  compared without spacing or case) or in any log line.

## Test data

Published examples (with their sources in `support/values.ts`) and values
generated in memory from fixed labels. Nothing personal is written to the
repository.

## Evaluation runs (P13)

- `npm run eval:multiturn -- [--no-build] [--chats 10] [--sites chatgpt,claude,gemini]`:
  scripted chats of 5 to 9 turns on the three copies; the copy's reply
  handler writes the stand-ins back in the forms real replies use. Measures
  restoration after each reply and after a reload, stand-ins left visible,
  the user's messages shown with real values, the same stand-in on repeats,
  and searches every request for every real value. Writes
  `eval/results/multiturn/results.{md,json}` (counts only).
- `npm run eval:answer:standins -- [--no-build] [--limit N]`: the
  PromptVeil condition of the answer-quality evaluation
  (`eval/answer/README.md`): each task typed into a new chat on the ChatGPT
  copy, whose reply handler asks the answer model (Gemini API, cached) with
  exactly the prompt the copy received; the restored reply is read from the
  page. Needs GEMINI_API_KEY; continues after the tasks already recorded.
- `node tests/live/capture-upload.ts [--site chatgpt] [--set basic|names]`:
  development discovery of a live site's file uploads (dedicated profile,
  devlogs build): fictional files attached through the page's own input,
  every request summarised by structure only (method, host, path with IDs
  replaced, body kind and size, JSON key names) with the net's log lines.
- `npm run live:leak`: the live HAR leak test on ChatGPT through the live
  harness (dedicated profile, devlogs build): the procedure's fictional
  prompts, a rename and a reload, a sanitised HAR of what the browser sent
  (no headers, cookies or responses), the harness audit and the HAR
  scanner; the HAR is deleted after the scan unless `--keep`.
- `npm run scan:har -- --har <file.har> --values <values.txt>`: the same
  leak search on a HAR file exported from DevTools on a live site (outgoing
  URLs, bodies and WebSocket frames only; headers and cookies are not read).
