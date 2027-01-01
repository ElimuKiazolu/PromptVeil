"""Builds the risk-meter agreement set (P13): 100 English prompts for human
risk labels, compared with the extension's re-identification risk meter.

The prompts are written from parts: an everyday request, zero to five
details about the writer (quasi-identifiers), and sometimes a direct
identifier (a name, email address or phone number, which PromptVeil
replaces with a stand-in) or a well-known public name (left as written).
The details cover the meter's categories (age, town, employer, job, date,
gender, condition, family) and kinds it does not look for (nationality,
religion, a rare event, a vehicle, a described home, a school, a pet's name,
a club), so agreement is not built into the set. Strata: 20 prompts each
with 0, 1, 2, 3 and 4-5 details.

Names, emails and phone numbers come from tests/fixtures/identities.json
(fictional, reserved ranges). Everything is seeded: the same file comes out
every time (its SHA-256 is printed and checked by the later steps).

Writes eval/risk/prompts.jsonl: {id, text, details[], direct, public}.
The detail kinds are for analysis only; raters never see them.

Usage: python build_prompts.py [--out prompts.jsonl]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import random
from pathlib import Path

HERE = Path(__file__).resolve().parent
IDENTITIES = HERE.parent.parent / "extension" / "tests" / "fixtures" / "identities.json"
SEED = 1301
PER_STRATUM = 20

REQUESTS = [
    "Can you help me write a short email asking for a week off work?",
    "Please draft a polite message to my landlord about a broken boiler.",
    "Help me plan meals for a busy week on a small budget.",
    "Can you rewrite my cover letter so it sounds more confident?",
    "I need a summary of my situation for a new doctor. Can you tidy it up?",
    "Write a short bio I can use on a community noticeboard.",
    "Can you suggest a training plan for a first 10 km run?",
    "Help me write a complaint to my internet provider about outages.",
    "Please turn these notes into a friendly introduction for a new team.",
    "Can you help me prepare for a job interview next month?",
    "Draft a message to my neighbours about a street party.",
    "Help me write a letter to my child's teacher about homework.",
    "What should I put in a reference request to a former manager?",
    "Can you help me explain a gap in my CV?",
    "Please write a short thank-you note to the nurses who looked after me.",
    "Help me word a post asking for a lost cat to be returned.",
    "Can you check this apology to a friend for missing her birthday?",
    "Suggest questions I should ask at a first meeting with a financial adviser.",
    "Help me write an appeal against a parking fine.",
    "Can you make this volunteer application sound better?",
]

# (kind, meter category or None, phrases). A None category is a detail the
# meter has no pattern for.
DETAILS: list[tuple[str, str | None, list[str]]] = [
    ("age", "AGE", ["I'm 34 years old.", "I am 61.", "I turned 27 last spring.", "I'm 45 this year."]),
    ("town", "TOWN", ["I live in Leeds.", "I'm based in Dundee.", "I moved to Galway last year.", "I grew up in Harrogate and still live there."]),
    ("employer", "EMPLOYER", ["I work at Northfield General Hospital.", "I work for the county council.", "I teach at a primary school nearby.", "I study at the local college."]),
    ("job", "JOB", ["I'm a night-shift nurse.", "I work as a bus driver.", "I'm an accountant.", "I'm a pharmacist."]),
    ("date", "DATE", ["The problem started on 14 March.", "My appointment is on 3rd June.", "It happened on 12/09/2026.", "The party is on 21 August."]),
    ("gender", "GENDER", ["I'm a woman in a mostly male team.", "I'm a man in my thirties.", "I'm a mother of two.", "I'm a trans woman."]),
    ("condition", "CONDITION", ["I have cystic fibrosis.", "I was diagnosed with multiple sclerosis.", "I live with epilepsy.", "I have type 1 diabetes."]),
    ("family", "FAMILY", ["My daughter starts school soon.", "My husband works away a lot.", "I look after my elderly father.", "My brother is staying with us."]),
    ("nationality", None, ["I'm originally from Brazil.", "I'm Polish and my English is not perfect.", "I came here from Nigeria ten years ago.", "I'm Canadian."]),
    ("religion", None, ["I'm a practising Sikh.", "I keep kosher.", "I go to the mosque on Fridays.", "I sing in my church choir."]),
    ("rare-event", None, ["I won the regional chess final last year.", "I was on the local news after rescuing a swimmer.", "I'm the only person on my street with a pilot's licence.", "I ran the marathon dressed as a lighthouse."]),
    ("vehicle", None, ["I drive a red 1998 Saab convertible.", "I ride a yellow cargo bike to work.", "My car is the only purple Land Rover in the area.", "I park my camper van outside the house."]),
    ("home", None, ["We live in the blue house next to the bakery on the corner.", "Our flat is above the only chip shop on the high street.", "We have the house with the big windmill in the garden.", "I live in the last cottage before the ferry pier."]),
    ("school", None, ["My son is in year 4.", "I'm in my final year of sixth form.", "My twins are in the same reception class.", "I finished my nursing degree in 2019."]),
    ("pet", None, ["My dog is called Biscuit.", "Our parrot, Admiral, talks all day.", "My three-legged cat, Pepper, is known on our street.", "I walk two greyhounds every morning."]),
    ("club", None, ["I coach the under-12 football team.", "I'm treasurer of the allotment society.", "I play trombone in the town brass band.", "I run the Tuesday book club at the library."]),
]

PUBLIC = [
    "I'm writing about Barack Obama's memoir for a book club.",
    "I saw Taylor Swift in concert last month.",
    "My essay compares Angela Merkel and Margaret Thatcher.",
    "I'm reading a biography of Nelson Mandela.",
    "We watched a documentary about Serena Williams.",
    "I want a quiz about Marie Curie for my class.",
]


def load_identities() -> list[dict[str, str]]:
    records = json.loads(IDENTITIES.read_text(encoding="utf-8"))
    return [
        {
            "name": r["name"]["value"],
            "email": r["email"]["value"],
            "phone": r["phone"]["value"],
            "country": r["country"],
        }
        for r in records
    ]


# Fixture phone numbers in never-issued fictional ranges (NANP 555-01xx,
# Ofcom's drama range, a French example) are left as written by the
# detector by design, so they cannot stand for a real number here.
FICTIONAL_RANGE_PHONES = {"US", "GB", "FR", "CA"}


def direct_sentence(kind: str, identity: dict[str, str], rng: random.Random) -> str:
    if kind == "name":
        return rng.choice(["My name is {v}.", "I'm {v}.", "Sign it from {v}."]).format(v=identity["name"])
    if kind == "email":
        return rng.choice(["You can reach me at {v}.", "My email is {v}."]).format(v=identity["email"])
    return rng.choice(["My number is {v}.", "Call me on {v} if needed."]).format(v=identity["phone"])


def build(seed: int = SEED) -> list[dict[str, object]]:
    rng = random.Random(seed)
    identities = load_identities()
    counts = [0] * PER_STRATUM + [1] * PER_STRATUM + [2] * PER_STRATUM + [3] * PER_STRATUM
    counts += [4 + (i % 2) for i in range(PER_STRATUM)]
    rng.shuffle(counts)
    public_slots = set(rng.sample(range(len(counts)), len(PUBLIC)))
    public_iter = iter(PUBLIC)
    records: list[dict[str, object]] = []
    for index, count in enumerate(counts):
        request = REQUESTS[index % len(REQUESTS)]
        picked = rng.sample(DETAILS, count)
        sentences = [rng.choice(phrases) for _, _, phrases in picked]
        parts = list(sentences)
        direct = rng.choice(["none", "none", "name", "email", "phone"])
        if direct != "none":
            pool = identities
            if direct == "phone":
                pool = [i for i in identities if i["country"] not in FICTIONAL_RANGE_PHONES]
            parts.append(direct_sentence(direct, rng.choice(pool), rng))
        public = index in public_slots
        if public:
            parts.insert(0, next(public_iter))
        text = " ".join([*parts, request]) if parts else request
        records.append(
            {
                "id": f"risk-{index:03d}",
                "text": text,
                "details": [kind for kind, _, _ in picked],
                "meterDetails": [category for _, category, _ in picked if category is not None],
                "direct": direct,
                "public": public,
            }
        )
    return records


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", default=str(HERE / "prompts.jsonl"))
    args = parser.parse_args()
    lines = [json.dumps(r, ensure_ascii=False, sort_keys=True) for r in build()]
    data = ("\n".join(lines) + "\n").encode("utf-8")
    Path(args.out).write_bytes(data)
    print(f"{len(lines)} prompts, sha256 {hashlib.sha256(data).hexdigest()}")


if __name__ == "__main__":
    main()
