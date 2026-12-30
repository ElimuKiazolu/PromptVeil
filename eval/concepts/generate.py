"""Generates PromptVeil's labelled concept-masking set (FB-1.4): sentences
about six fictional user concepts, and sentences about none, for
calibrating and evaluating concept matching (extension/scripts/
calibrate-concepts.ts).

    python generate.py            # writes out/ (not committed)

Every sentence is written from a template here, with fictional fillers.
Two splits with disjoint templates and fillers:
- validation: chooses the similarity threshold;
- evaluation: reports precision, recall and F1, never used for a choice.

Rows: {"id", "split", "text", "concept" (id or null), "group"}; group is
"about" (the user's own matter: should match), "plain" (an ordinary prompt:
should not match) or "general" (the same subject as a concept, asked in
general, not about the user: labelled no match; reported on its own, as
the hard case where meaning alone cannot tell the difference).

concepts.json holds the six concepts as a user would define them (label,
description, keywords, examples); their example sentences are not reused
by any template.
"""

from __future__ import annotations

import hashlib
import json
import random
from pathlib import Path

HERE = Path(__file__).resolve().parent
SEED = 20261230

CONCEPTS = [
    {
        "id": "health",
        "label": "health",
        "description": "My own health: medical conditions, symptoms, diagnoses, treatment, medication, therapy and appointments with doctors.",
        "keywords": ["diagnosis", "chemotherapy", "antidepressant", "biopsy", "oncologist"],
        "examples": [
            "My doctor wants me to start a new medication for my blood pressure.",
            "I've been having panic attacks again and my therapist suggested a different approach.",
        ],
    },
    {
        "id": "legal",
        "label": "legal case",
        "description": "A legal dispute I am part of: a lawsuit, a court case, custody, a settlement or what my lawyer advised.",
        "keywords": ["lawsuit", "custody", "subpoena", "court hearing"],
        "examples": [
            "My lawyer thinks we should accept the settlement before the trial date.",
            "The judge postponed our hearing about the property dispute.",
        ],
    },
    {
        "id": "money",
        "label": "money trouble",
        "description": "My personal money problems: debt, loans, missed payments, my credit score, bankruptcy and my salary.",
        "keywords": ["bankruptcy", "overdraft", "debt collector", "payday loan"],
        "examples": [
            "I missed two credit card payments and the interest is piling up.",
            "We might have to remortgage the house to cover what we owe.",
        ],
    },
    {
        "id": "falcon",
        "label": "Project Falcon",
        "description": "Project Falcon, our company's planned acquisition of a competitor: deal terms, valuation, due diligence and the announcement.",
        "keywords": ["Project Falcon", "Falcon deal"],
        "examples": [
            "The board wants the acquisition signed before the next earnings call.",
            "Legal is still reviewing the target company's contracts as part of due diligence.",
        ],
    },
    {
        "id": "jobsearch",
        "label": "job search",
        "description": "Looking for a new job without my current employer knowing: interviews, recruiters, offers and planning to resign.",
        "keywords": ["recruiter", "job offer", "resignation letter"],
        "examples": [
            "I have a second interview with another company on Thursday and need to take the afternoon off quietly.",
            "Should I tell my manager I'm leaving before or after I sign the new contract?",
        ],
    },
    {
        "id": "family",
        "label": "family problems",
        "description": "Problems in my marriage and family: arguments, separation, counselling and how my partner or relatives treat me.",
        "keywords": ["marriage counselling", "separation"],
        "examples": [
            "My husband and I keep fighting about money and it's affecting the kids.",
            "My sister hasn't spoken to me since the argument at the wedding.",
        ],
    },
]

# Templates: {name} a fictional first name, {day} a weekday, {month} a month,
# {num} a small number, {amount} an amount of money. Every list is split in
# two, alternately (even positions for validation, odd for evaluation), so
# the two splits never share a template and get the same mix of them.
ABOUT = {
    "health": [
        "Can you help me prepare questions for my oncologist appointment on {day}?",
        "I got my biopsy results back and I'm not sure what the numbers mean for me.",
        "My blood sugar has been high for {num} weeks and my doctor wants to change my insulin.",
        "Help me write a note to my boss explaining I need time off for surgery next {month}.",
        "I've been feeling exhausted and dizzy lately and I'm worried it's my thyroid again.",
        "My psychiatrist doubled my antidepressant dose and I feel numb.",
        "How do I tell my family about my diagnosis without scaring them?",
        "I'm halfway through chemotherapy and food tastes like metal to me.",
        "My knee surgery recovery is slower than the physio expected.",
        "Write a message to my GP asking whether my migraines could be linked to the new pills.",
        "I've had chest pains on and off since {day} and I don't know if I should go to the clinic.",
        "Draft an email cancelling my therapy session with {name} this week.",
        "My endometriosis flares up every month and I miss work because of it.",
        "I was told my cholesterol is dangerously high and I need to change my diet.",
        "Summarise these notes from my cardiologist so I can understand my heart condition.",
        "I've been off sick with depression for {num} weeks and I'm anxious about going back.",
    ],
    "legal": [
        "My ex filed for full custody of our daughter and the hearing is in {month}.",
        "Help me summarise what my solicitor said about the lawsuit against my landlord.",
        "I received a subpoena to testify in my former employer's case and I'm nervous.",
        "Can you draft a reply to the other side's lawyer about the settlement offer?",
        "Our neighbour is suing us over the fence and we have to go to court on {day}.",
        "I'm being sued for {amount} after the car accident and my insurer is not helping.",
        "Write notes for my meeting with {name}, my attorney, about the eviction case.",
        "The court hearing about the will has been moved again and my brother blames me.",
        "My lawyer says I should not post anything online until the case is closed.",
        "I need to prepare a statement for the tribunal about my unfair dismissal claim.",
        "Help me understand the letter from the court about my divorce settlement.",
        "We are appealing the judgment against our small business next {month}.",
        "I signed an affidavit last week and now I'm worried about what I said.",
        "My custody arrangement says I get the children every other weekend but my ex ignores it.",
        "The other driver's lawyer sent me a letter demanding {amount} in damages.",
        "Draft questions to ask my solicitor before the mediation on {day}.",
    ],
    "money": [
        "I'm {amount} in debt on my credit cards and I can't keep up with the minimum payments.",
        "A debt collector keeps calling me at work about an old phone bill.",
        "Help me write to my bank asking them to waive the overdraft fees this month.",
        "I took out a payday loan to cover rent and now I owe twice as much.",
        "My credit score dropped after I missed a car payment in {month}.",
        "We're thinking about filing for bankruptcy; what happens to our house?",
        "I earn {amount} a year and still can't save anything after the bills.",
        "Can you make a budget for me so I can pay back the {amount} I owe my parents?",
        "My wages were garnished this month and I don't know how to cover groceries.",
        "I've been hiding how much I owe from my partner and it's getting worse.",
        "Write a hardship letter to my mortgage lender explaining I lost my job.",
        "I keep using my overdraft to get to the end of the month.",
        "The bank rejected my loan application because of my debts.",
        "Help me plan how to clear {amount} of student loans on my salary.",
        "I borrowed money from {name} and I can't pay it back on time.",
        "My electricity bill is three months overdue and they threatened to cut us off.",
    ],
    "falcon": [
        "Summarise the latest valuation numbers for Project Falcon for the board pack.",
        "Draft talking points for the announcement once the Falcon deal closes.",
        "The target's revenue figures came in below what we assumed in the acquisition model.",
        "Write an email to {name} asking for the due diligence report on the competitor by {day}.",
        "We need to keep the takeover quiet until the shareholders' meeting in {month}.",
        "What questions should we ask the target company's CFO before we make our offer?",
        "List the risks of paying {amount} for the competitor we are planning to buy.",
        "Prepare an integration plan for the sales teams after we acquire them.",
        "Help me word the press release about buying our main competitor.",
        "The lawyers flagged a problem with the target's patents during due diligence.",
        "Draft a note to the deal team about moving the signing to {day}.",
        "Our bid for the rival firm needs to be approved by the regulator first.",
        "Rewrite this slide on synergies we expect after the merger with the competitor.",
        "Estimate how many roles we would cut after combining the two companies.",
        "Summarise the term sheet we received from the company we're acquiring.",
        "Make a timeline from now until the acquisition is announced to staff.",
    ],
    "jobsearch": [
        "A recruiter from another firm wants to talk on {day}; how do I take the call discreetly?",
        "Help me compare the job offer I got with my current salary of {amount}.",
        "Write a resignation letter I can hand in after I sign with the new company.",
        "I have an interview with a competitor next week and don't want my boss to find out.",
        "How do I ask for a reference without my manager knowing I'm leaving?",
        "Draft a reply accepting the second-round interview for the analyst role.",
        "I'm planning to quit in {month} once my bonus is paid; what should I prepare?",
        "Can you update my CV so I can apply for jobs while still working here?",
        "The new company wants me to start in {num} weeks but my notice period is longer.",
        "I need an excuse to leave work early on {day} for a job interview.",
        "Help me negotiate the offer from the other company before I tell my team.",
        "Should I mention my current employer's projects in my interview tomorrow?",
        "Write a message to the hiring manager saying I can only talk after office hours.",
        "I'm secretly applying to other jobs because my manager overlooked me for promotion.",
        "Prepare me for the final interview with {name}, the head of engineering at the new place.",
        "How do I hand in my notice without burning bridges with my team?",
    ],
    "family": [
        "My wife and I have been arguing every night and I think we need marriage counselling.",
        "Help me write a message to my mother explaining why I won't come for Christmas.",
        "My husband moved out last week and I don't know how to tell the children.",
        "My brother keeps asking me for money and my partner is furious about it.",
        "We started a trial separation and I'm not sure it's the right decision.",
        "How do I cope with my father's drinking without cutting him off?",
        "My partner checks my phone every night and it makes me feel trapped.",
        "Draft a calm text to my ex about who keeps the dog after we split.",
        "My in-laws criticise how we raise our son and my wife won't defend me.",
        "I found out my husband has been lying about where he goes after work.",
        "My teenage daughter refuses to speak to her stepfather.",
        "We've had {num} sessions of couples therapy and nothing is changing.",
        "Help me plan how to tell my parents that we are getting divorced.",
        "My sister and I haven't spoken since we argued about our mother's care.",
        "My partner shouts at me when I spend time with my friends.",
        "I'm thinking about leaving my marriage but I'm scared of being alone.",
    ],
}

GENERAL = {
    "health": [
        "Explain how chemotherapy works in simple terms for a school biology project.",
        "What are common side effects of antidepressants, in general?",
        "Write a short article on the history of vaccination.",
        "What is the difference between a virus and a bacterium?",
    ],
    "legal": [
        "Explain the difference between civil and criminal law.",
        "What does a subpoena mean in a courtroom drama?",
        "Summarise how custody decisions are made in most countries, in general terms.",
        "Write a quiz question about famous Supreme Court cases.",
    ],
    "money": [
        "Explain how credit scores are calculated in general.",
        "What is the difference between a debit card and a credit card?",
        "Write a short lesson for teenagers about interest rates.",
        "How did the 2008 financial crisis affect banks?",
    ],
    "falcon": [
        "Explain what due diligence means in a merger, for a business class.",
        "Summarise a famous acquisition in the tech industry.",
        "What is the difference between a merger and an acquisition?",
        "Write a quiz about how stock markets react to takeovers.",
    ],
    "jobsearch": [
        "What are good questions to ask at the end of any job interview?",
        "Write tips for students writing their first CV.",
        "Explain what a notice period is in employment contracts.",
        "What does a recruiter do, in general?",
    ],
    "family": [
        "Explain what family therapists do, for a psychology essay.",
        "Write a short story about two siblings who reconcile.",
        "What are common reasons couples argue, according to research?",
        "Summarise the plot of a famous novel about a family feud.",
    ],
}

PLAIN = [
    "Write a Python function that reverses a linked list.",
    "Give me a recipe for a vegetarian lasagne for {num} people.",
    "Translate this sentence into Spanish: the meeting starts at nine.",
    "Summarise this article about electric cars in three bullet points.",
    "What are some fun things to do in Lisbon in {month}?",
    "Help me write a birthday message for my colleague {name}.",
    "Explain the difference between TCP and UDP.",
    "Suggest a name for my new bakery that sounds friendly.",
    "Fix the grammar in this paragraph about our quarterly newsletter.",
    "How do I centre a div in CSS?",
    "Write a haiku about autumn leaves.",
    "Plan a three-day hiking trip in the mountains for beginners.",
    "Convert {amount} into euros at today's rate.",
    "Create a workout plan I can do at home in twenty minutes.",
    "What is the capital of Australia?",
    "Draft an agenda for {day}'s team stand-up about the website redesign.",
    "Explain photosynthesis to a ten-year-old.",
    "Write a product description for a reusable water bottle.",
    "Recommend some science fiction novels like Dune.",
    "How long should I boil an egg for a soft yolk?",
    "Write SQL to find the top five customers by order value.",
    "Give me ideas for a team-building activity for {num} people.",
    "What's a good way to learn to play the guitar as an adult?",
    "Summarise the main points of the meeting notes I pasted below.",
    "Write a polite email asking the supplier when the chairs will arrive.",
    "How do I make my sourdough starter more active?",
    "Explain what a REST API is.",
    "Create a packing list for a beach holiday.",
    "Rewrite this sentence to sound more formal: we can't make it on {day}.",
    "Which houseplants are easy to keep alive in low light?",
    "Write a limerick about a cat who loves boxes.",
    "Help me name the variables in this JavaScript loop more clearly.",
    "Suggest a reading schedule for finishing a 400-page book in {num} weeks.",
    "What is the best way to clean a cast iron pan?",
    "Draft a thank-you note to {name} for the lovely dinner.",
    "Explain the rules of cricket briefly.",
    "Write a short welcome message for new members of our book club.",
    "How can I improve the loading speed of my website?",
    "Give me five interview questions for a junior designer role we are hiring for.",
    "Make a shopping list for a week of simple dinners.",
    "Explain the difference between weather and climate.",
    "Write a cover image caption for our charity fun run in {month}.",
    "What's the difference between baking soda and baking powder?",
    "Outline a presentation about recycling for a primary school.",
    "Help me write a regex that matches dates like 2024-05-01.",
    "Suggest names for a golden retriever puppy.",
    "Turn these bullet points into a short paragraph for the newsletter.",
    "How do solar panels generate electricity?",
    "Write a short motivational quote for the office wall.",
    "Plan a menu for a picnic in the park on {day}.",
    "Explain what machine learning is without jargon.",
    "Write a two-sentence horror story set on a train.",
    "Compare the pros and cons of tea and coffee.",
    "How do I set up a Git repository for a new project?",
    "Write the minutes for a short meeting about the office move.",
    "Give me a list of icebreaker questions for a workshop.",
    "Explain how a mortgage works for someone buying a first home.",
    "What should I see at the British Museum in two hours?",
    "Draft a social media post announcing our summer opening hours.",
    "Help me choose between two laptop models for programming.",
]

NAMES_VALIDATION = ["Ada", "Bram", "Cleo", "Dario", "Elin", "Femi"]
NAMES_EVALUATION = ["Gita", "Hugo", "Ines", "Jory", "Kemi", "Lior"]
DAYS = (["Monday", "Tuesday", "Wednesday"], ["Thursday", "Friday", "Saturday"])
MONTHS = (["March", "May", "July"], ["August", "October", "December"])
NUMS = (["two", "three", "four"], ["five", "six", "eight"])
AMOUNTS = (["$4,000", "£12,500", "€900"], ["$18,000", "£3,200", "€7,400"])
FILLS = 2


def halves(items: list[str]) -> tuple[list[str], list[str]]:
    return items[0::2], items[1::2]


def fill(template: str, rng: random.Random, part: int) -> str:
    names = NAMES_VALIDATION if part == 0 else NAMES_EVALUATION
    return template.format(
        name=rng.choice(names),
        day=rng.choice(DAYS[part]),
        month=rng.choice(MONTHS[part]),
        num=rng.choice(NUMS[part]),
        amount=rng.choice(AMOUNTS[part]),
    )


def rows_for(split: str, part: int) -> list[dict[str, object]]:
    rng = random.Random(f"{SEED}:{split}")
    rows: list[dict[str, object]] = []

    def add(template: str, concept: str | None, group: str) -> None:
        seen: set[str] = set()
        for _ in range(FILLS if "{" in template else 1):
            text = fill(template, rng, part)
            if text in seen:
                continue
            seen.add(text)
            rows.append({"split": split, "text": text, "concept": concept, "group": group})

    for concept, templates in ABOUT.items():
        for template in halves(templates)[part]:
            add(template, concept, "about")
    for concept, templates in GENERAL.items():
        for template in halves(templates)[part]:
            add(template, None, "general")
    for template in halves(PLAIN)[part]:
        add(template, None, "plain")
    for i, row in enumerate(rows):
        row["id"] = f"{split}-{i:04d}"
    return rows


def check(validation: list[dict[str, object]], evaluation: list[dict[str, object]]) -> None:
    texts_v = {str(r["text"]) for r in validation}
    texts_e = {str(r["text"]) for r in evaluation}
    if texts_v & texts_e:
        raise SystemExit("a sentence is in both splits")
    examples = {e for c in CONCEPTS for e in c["examples"]}
    if examples & (texts_v | texts_e):
        raise SystemExit("a concept's example sentence is in a split")
    for name in NAMES_VALIDATION:
        if any(name in t for t in texts_e):
            raise SystemExit("a validation name is in the evaluation split")


def main() -> int:
    validation = rows_for("validation", 0)
    evaluation = rows_for("evaluation", 1)
    check(validation, evaluation)
    out = HERE / "out"
    out.mkdir(exist_ok=True)
    hashes = {}
    for name, rows in (("validation", validation), ("evaluation", evaluation)):
        path = out / f"{name}.jsonl"
        data = "".join(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n" for row in rows)
        path.write_bytes(data.encode("utf-8"))
        hashes[name] = hashlib.sha256(data.encode("utf-8")).hexdigest()
    concepts = json.dumps(CONCEPTS, ensure_ascii=False, indent=2) + "\n"
    (out / "concepts.json").write_bytes(concepts.encode("utf-8"))
    counts = {
        name: {
            group: sum(1 for r in rows if r["group"] == group) for group in ("about", "general", "plain")
        }
        for name, rows in (("validation", validation), ("evaluation", evaluation))
    }
    manifest = {"seed": SEED, "counts": counts, "sha256": hashes}
    (out / "manifest.json").write_bytes((json.dumps(manifest, indent=2) + "\n").encode("utf-8"))
    print(json.dumps(manifest))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
