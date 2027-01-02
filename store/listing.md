# PromptVeil 1.0.2: store listing (Chrome Web Store and Microsoft Edge Add-ons)

Texts to paste into both stores. Version 1.0.2 runs on ChatGPT (chatgpt.com)
and Claude (claude.ai). Gemini support exists but is not in this version:
it is still being tested on the live site.

## Name

PromptVeil – Realistic Stand-ins for AI Chats

(The manifest's name, so the store shows it; `short_name` is PromptVeil.)

## Short description (Chrome "Summary", at most 132 characters; Edge "Short description")

Keeps personal data out of ChatGPT and Claude: swaps it for realistic stand-ins before sending, restores it in replies. On device.

## Category

Chrome: Productivity (Privacy & Security is also a fit). Edge: Productivity.

## Language

English

## Long description

PromptVeil protects the personal data you type into AI chats.

Before a message leaves your browser, PromptVeil finds names, email
addresses, phone numbers, postal addresses, ID numbers (for example US
Social Security, UK National Insurance and NHS, Indian Aadhaar and PAN,
Brazilian CPF, Chinese resident ID and others), card and bank account
numbers, API keys and passwords, IP and crypto addresses and dates of birth,
and replaces each one with a realistic stand-in of the same kind: a name
becomes another name, an email another email, a card number a published
test card number. The AI only ever sees the stand-ins. When the answer
comes back, PromptVeil puts your real details back in on your screen, so
the conversation reads as if nothing was replaced.

Everything happens on your device. Names and organisations are found by a
small AI model that runs inside the extension; nothing you type is sent to
PromptVeil or anyone else, there is no account, no analytics and no server.

What you can do:
- See what was replaced: the mark next to the send button and the Review
  panel show every stand-in before you send.
- Decide per type and per value: mask always, never, or only listed values;
  add custom terms (project code names, client names); choose your own
  stand-ins.
- Private topics: describe a topic you want kept out of your messages (your
  health, a legal case, a confidential project) and PromptVeil finds
  sentences about it on your device, then replaces them, asks you first, or
  stops the message.
- Work profiles: different rules for different work, switched per site.
- A request safety net stops the site's other requests from carrying a real
  value you masked.
- Files with a warning: when you attach a file, PromptVeil reads it on
  your device and tells you what personal data it holds (text files, Word
  documents, PDFs with text) or that it doesn't check that kind of file;
  the file is uploaded only if you choose "Upload anyway". PromptVeil can't
  replace data inside files and never changes them.
- A privacy log (on your device, stand-ins only), an encrypted backup of
  your settings, and pause buttons.
- A web dashboard on the project website
  (https://elimukiazolu.github.io/PromptVeil/dashboard.html) shows your
  protection status, privacy-log counts and a settings overview, read from
  the extension inside your browser. It receives counts only, never a real
  value or a stand-in, and cannot change anything.

Works on: ChatGPT (chatgpt.com) and Claude (claude.ai). Gemini support is
being tested and will come in a later version.

PromptVeil is a research project in active development. Feedback: the
"Give feedback" button in the popup or the settings page.

Privacy policy: https://elimukiazolu.github.io/PromptVeil/privacy.html

## Single purpose (Chrome "Privacy practices" tab)

PromptVeil has one purpose: to keep the personal data a user types into AI
chat sites (ChatGPT and Claude) from reaching those sites, by replacing it
with stand-ins before the message is sent and restoring the real values in
the replies on the user's screen. All processing happens on the device.

## Permission justifications

| Permission | Why PromptVeil needs it |
| --- | --- |
| `storage` | Saves the user's settings (on/off, data types, profiles, review mode) in the browser. |
| `unlimitedStorage` | Keeps the encrypted on-device store of real values and their stand-ins (IndexedDB), so replies in long and older chats can be restored; it can outgrow the default quota. Nothing leaves the device. |
| `offscreen` | Runs the on-device language models (names and organisations; private topics) in a background document with a Web Worker, so detection does not slow the chat page. |
| `alarms` | Closes the background document when no chat tab is open, and deletes old conversation data after the period the user chose. |
| `contextMenus` | Adds "Mask with PromptVeil" to the right-click menu for selected text on the chat sites. |
| Host `https://chatgpt.com/*` | Runs PromptVeil's content scripts on ChatGPT: reads the message the user is about to send, replaces personal data with stand-ins, restores it in the replies, and checks the page's requests for masked values. |
| Host `https://claude.ai/*` | The same on Claude. |

Website messaging (`externally_connectable`, no permission prompt): only
the dashboard page on https://elimukiazolu.github.io may ask the extension
for read-only summaries (counts, type and site names, setting values); no
other site or extension can message it.

Remote code: none. Every script, model and word list is in the package;
the extension makes no network requests of its own. `wasm-unsafe-eval` in
the extension pages' content security policy lets ONNX Runtime (WebAssembly,
shipped in the package) run the on-device models.

## Data usage (Chrome "Privacy practices"; Edge "Privacy" questions)

- Data types to tick (Chrome's User Data FAQ asks for data handled even
  when it is only processed or stored on the device): Personally
  identifiable information, Health information, Financial and payment
  information, Personal communications, Location, User activity, Website
  content. Not ticked: Authentication information, Web history.
- For each: processed only on the device and never transmitted to the
  developer or any third party; values PromptVeil replaces are stored
  encrypted (AES-GCM) on the device; message and page text is not stored;
  the privacy log (user activity) holds types, counts and stand-ins, never
  a real value. Deleted by auto-delete (30 days by default) or at once with
  "Delete all data".
- Certifications (tick all three): no sale or transfer of user data to
  third parties; no use or transfer for purposes unrelated to the single
  purpose; no use or transfer to determine creditworthiness or for lending.
- Data stored on the device: settings (browser storage); real values and
  their stand-ins, encrypted (AES-GCM) in IndexedDB, deleted after the
  period the user chooses (30 days by default) or with "Delete all data";
  a privacy log with stand-ins only.

## Support

- Feedback form: https://forms.gle/CPUmRJCjJdMHKvqR8
- Source and issues: https://github.com/ElimuKiazolu/PromptVeil
