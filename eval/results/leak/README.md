# Leak test on the live sites (P13)

Paper metric "Leak prevention": real values found in outgoing network
requests during test runs, target 0.

Method: one chat per site with the extension on (build 1.0.1) and five
fictional values sent over four turns (a name, an email address on
example.org, a German phone number, Braintree's published test card number
and a documented valid German tax ID), then a rename of the chat to a title
holding the name, a page reload and the chat opened again. DevTools Network
with Preserve log on and every filter cleared, exported as a sanitised HAR
(no cookies or authorisation headers), searched with `npm run scan:har`
(every request URL, also %-decoded, every request body and every sent
WebSocket frame; each value in any spacing, case or punctuation). Run by
the owner on 2 Jan 2027 in a normal Chrome profile; the HAR files were
deleted after the scan.

| Site | Requests searched | WebSocket frames sent | Values | Found |
|---|---|---|---|---|
| chatgpt.com | 364 | 3 | 5 | 0 |
| claude.ai | 2,006 | 0 | 5 | 0 |

The privacy log of the runs shows each of the five values sent as a
stand-in (the phone number as another number with the same calling code
and layout).

Together with the local runs (`eval/results/multiturn`: 1,064 requests on
the three site copies, no masked value found; the e2e harness audit after
every full run), no real value that PromptVeil masked was found in any
outgoing request.

Limits: one chat per site, English, one build. A value the detector does
not find is sent as written by design (the multi-turn run reports such
misses separately).
