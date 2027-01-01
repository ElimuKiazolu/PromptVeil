# Multi-turn restoration and leak test

Seed 1303, 10 chats per site, 5 to 9 turns each, local copies of the sites. Rates in %, 95% Wilson intervals.

| Site | Chats | Turns | Mentions | Restored (reply) | Stand-in visible (reply) | Restored (after reload) | User messages shown real | Same stand-in on repeat |
|---|---|---|---|---|---|---|---|---|
| chatgpt | 10 | 75 | 215 | 100.0 (98.2–100.0) | 0.0 (0.0–1.8) | 100.0 (98.2–100.0) | 75/75 | 19/19 |
| claude | 10 | 78 | 229 | 100.0 (98.4–100.0) | 0.0 (0.0–1.6) | 100.0 (98.4–100.0) | 78/78 | 20/20 |
| gemini | 10 | 73 | 214 | 100.0 (98.2–100.0) | 0.0 (0.0–1.8) | 100.0 (98.2–100.0) | 73/73 | 15/15 |
| All | 30 | 226 | 658 | 100.0 (99.4–100.0) | 0.0 (0.0–0.6) | 100.0 (99.4–100.0) | 226/226 | 54/54 |

**Restoration by value and form (after the reply, all sites)**

| Value | Form | Mentions | Restored | Stand-in visible |
|---|---|---|---|---|
| card | as-sent | 30 | 30 | 0 |
| card | last-four | 21 | 21 | 0 |
| dob | as-sent | 21 | 21 | 0 |
| dob | iso-date | 17 | 17 | 0 |
| email | as-sent | 161 | 161 | 0 |
| iban | as-sent | 26 | 26 | 0 |
| iban | compact | 24 | 24 | 0 |
| id | as-sent | 24 | 24 | 0 |
| id | compact | 20 | 20 | 0 |
| name | as-sent | 39 | 39 | 0 |
| name | first-name | 34 | 34 | 0 |
| name | last-name | 31 | 31 | 0 |
| name | possessive | 48 | 48 | 0 |
| phone | as-sent | 58 | 58 | 0 |
| phone | compact | 44 | 44 | 0 |
| phone | dashed | 60 | 60 | 0 |

**Leak test**

- Requests received by the copies: 1064.
- Real values found in them (every request, every value, decoded and in any spacing, case or punctuation): 3, of which in message text: 3.
- Values the detector left as written (not masked, so not a restoration case): 3.
- Turns whose received prompt did not match its template: 0.
