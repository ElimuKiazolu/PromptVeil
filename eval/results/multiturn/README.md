# Multi-turn restoration and leak test (P13)

`results.md` and `results.json` come from
`npm run eval:multiturn -- --no-build` in `extension/` (seed 1303; the
extension's e2e build in headless Chrome against the local copies of
ChatGPT, claude.ai and Gemini; method in the header of
`extension/tests/e2e/eval-multiturn.ts`).

Key figures (30 chats, 226 turns, 658 mentions of a stand-in in replies):

- Exact restoration: 658 of 658 mentions (100%, 95% interval 99.4–100)
  after each reply, and the same after each chat was reloaded; every form
  tested (possessives, first or last name alone, phone numbers with other
  spacing, card last four digits, IBANs and IDs without spaces, dates of
  birth in ISO form). Target: at least 98%.
- Stand-ins left visible: 0 of 658 (interval 0–0.6%). Target: at most 1%.
- The user's own messages shown with their real values: 226 of 226.
- A value repeated in a later turn got the same stand-in: 54 of 54.
- Leak test: 1,064 requests searched for every real value: none of the
  values PromptVeil masked appeared in any request. Three values reached
  the copies as written, all in message text: the same Indian Aadhaar
  number, once per site, written as 12 plain digits after "my ID number".
  The detector reports a plain 12-digit Aadhaar number only with a context
  word ("Aadhaar", "UID") nearby, to avoid false alarms on other 12-digit
  numbers; the 4-4-4 grouped form is reported without one. That is a
  detection limit (see the detection benchmark), not a restoration or
  network leak.

The copies' replies are scripted from the stand-ins each prompt carried, so
these figures measure PromptVeil's restoration and request safety net, not
how a real model rephrases values; the live leak check uses a HAR capture
and `npm run scan:har`.
