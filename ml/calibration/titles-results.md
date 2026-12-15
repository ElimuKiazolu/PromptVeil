# Short saved texts: write-check blocks on chat titles

Measured 2026-12-15 with `node scripts/measure-titles.ts` (shipped model, onnxruntime-node). Before = the check every write had until the P8.3 fix (no short-text rule); after = the write check with the rule (high score 0.5). Fresh conversation, home region GB. All titles are made up.

| Titles | n | blocked before | blocked after |
| --- | ---: | ---: | ---: |
| plain (no personal data) | 538 | 11.9 % | 1.1 % |
| person | 80 | 98.8 % | 98.8 % |
| org with legal form | 40 | 100.0 % | 100.0 % |
| org with kind word | 40 | 95.0 % | 95.0 % |
| bare org name | 40 | 100.0 % | 100.0 % |
| email | 40 | 100.0 % | 100.0 % |

## Blocked by high score (the rule with other thresholds; 1.01 = no high-score evidence)

| Titles | n | 0.50 | 0.55 | 0.60 | 0.65 | 0.70 | 0.75 | 0.80 | 0.85 | 0.90 | 0.95 | 1.01 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| plain | 538 | 1.1 % | 1.1 % | 1.1 % | 0.6 % | 0.6 % | 0.4 % | 0.4 % | 0.4 % | 0.4 % | 0.4 % | 0.4 % |
| person | 80 | 98.8 % | 98.8 % | 98.8 % | 98.8 % | 98.8 % | 97.5 % | 97.5 % | 97.5 % | 97.5 % | 97.5 % | 97.5 % |
| org with legal form | 40 | 100.0 % | 100.0 % | 100.0 % | 100.0 % | 100.0 % | 100.0 % | 100.0 % | 100.0 % | 100.0 % | 100.0 % | 100.0 % |
| org with kind word | 40 | 95.0 % | 95.0 % | 95.0 % | 95.0 % | 95.0 % | 95.0 % | 95.0 % | 95.0 % | 95.0 % | 95.0 % | 95.0 % |
| bare org name | 40 | 100.0 % | 97.5 % | 95.0 % | 95.0 % | 95.0 % | 87.5 % | 72.5 % | 70.0 % | 62.5 % | 55.0 % | 0.0 % |
| email | 40 | 100.0 % | 100.0 % | 100.0 % | 100.0 % | 100.0 % | 100.0 % | 100.0 % | 100.0 % | 100.0 % | 100.0 % | 100.0 % |

## Plain titles still blocked after

- Customer Feedback Summary: PERSON
- Customer Feedback Summary Ideas: PERSON
- Sql Query Help: ORG
- Pricing Page Copy: ORG
- Notes For Pricing Page Copy: ORG
- Grant Application Review: ORG

## Plain titles no longer blocked

- Rota Notes: was ORG
- Rota notes: was ORG
- Rota Notes Ideas: was ORG
- Rota notes ideas: was ORG
- Garden Ideas Ideas: was ORG
- Workout Routine Ideas: was ORG
- Notes For Customer Feedback Summary: was ORG
- Lesson Plan: was ORG
- Notes For Lesson Plan: was ORG
- Lesson Plan Ideas: was ORG
- Questions About Lesson Plan: was ORG
- Essay Outline: was ORG
- Notes For Essay Outline: was ORG
- Essay Outline Ideas: was ORG
- Essay outline ideas: was ORG
- Notes For Grocery List: was ORG
- Grocery List Ideas: was ORG
- Team Offsite Agenda Ideas: was ORG
- Data Cleaning Script: was ORG
- Notes For Data Cleaning Script: was ORG
- Data Cleaning Script Ideas: was ORG
- Questions About Data Cleaning Script: was ORG
- Moving House Checklist: was ORG
- Notes For Moving House Checklist: was ORG
- Questions About Moving House Checklist: was ORG
- Spanish Vocabulary Ideas: was ORG
- Sql Query Help Ideas: was ORG
- Newsletter Ideas: was ORG
- Notes For Newsletter Ideas: was ORG
- Newsletter Ideas Ideas: was ORG
- Office Move Ideas: was ORG
- Bug Triage Ideas: was ORG
- Pricing Page Copy Ideas: was ORG
- Questions About Pricing Page Copy: was ORG
- Help To Plan The Rota: was ORG
- How To Plan The Rota: was ORG
- Help To Compare Two Laptops: was ORG
- How To Compare Two Laptops: was ORG
- Help To Draft A Complaint Letter: was ORG
- How To Prepare For The Exam: was ORG
- How To Organise The Shed: was ORG
- Help To Choose A Paint Colour: was ORG
- How To Choose A Paint Colour: was ORG
- Help To Reply To The Landlord: was ORG
- How To Reply To The Landlord: was ORG
- Help To Tidy The Spreadsheet: was ORG
- How To Tidy The Spreadsheet: was ORG
- Draft Email To The Team: was ORG
- Email To The Team Review: was ORG
- Blog Post Review: was ORG
- Meeting Agenda Review: was ORG
- Newsletter Ideas Q1: was ORG
- Lesson Plan March: was ORG
- Essay Outline Q2: was ORG
- Rota Notes next week: was ORG
- Pricing Page Copy 2026: was ORG
- Essay Outline Q3: was ORG
- Book Club Questions Q2: was ORG

## Titles with personal data no longer blocked

None.
