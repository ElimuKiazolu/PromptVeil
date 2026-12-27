"""Template structure shared by both template sets.

Slots (labelled unless noted):
  {P1} {P2} {P3}    a person's whole name (PERSON); {P1g} given name alone,
                    {P1f} family name alone (PERSON)
  {O1} {O2}         an organisation (ORG)
  {A1}              an address on one line; {A1n} on several lines (ADDRESS)
  {E1}              P1's email; {E2} a role address (EMAIL)
  {PH1}             a phone number (PHONE)
  {CARD} {IBAN} {NID} {DOB} {SECRET} {IP}   rule types (CARD, BANK,
                    NATIONAL_ID, DOB, SECRET, IP); {NIDL} the ID's label word
                    (not labelled)
  {CITY}            a city on its own (not labelled: PromptVeil keeps it)
  {PUB} {PUBORG}    a public figure / well-known organisation (public: true)
  {WN} {WNg}        a person whose given name is an ordinary word
  {PO}              an organisation named after a person (ORG)
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

SLOT = re.compile(r"\{([A-Z]+[0-9]?[a-z]?)\}")


@dataclass(frozen=True)
class Template:
    id: str
    category: str
    text: str
    # Persons written about as women (pronouns in the text).
    female: tuple[str, ...] = ()
    # Names written in lower case (chat style).
    lower: bool = False
    # Template-level hard cases (e.g. "ordinary-words": no name at all).
    hard: tuple[str, ...] = field(default_factory=tuple)

    def slots(self) -> list[str]:
        return SLOT.findall(self.text)


def skeleton(text: str) -> str:
    """The text without slots, folded: two templates are the same template
    when their skeletons are equal."""
    return re.sub(r"\s+", " ", SLOT.sub("_", text)).strip().casefold()
