"""Fills a template for one region and split, and labels it.

Each slot's value is a segment of its own, so every labelled span starts
and ends on a token boundary. Tokens: runs of letters, digits and marks
(apostrophes inside a word kept), every other non-space character on its
own. Tags: BIO over every label; training maps the rule types to O.
"""
from __future__ import annotations

import random
import unicodedata
from dataclasses import dataclass

from . import hard, values
from .regions import Person, Region, Sources
from .templates import SLOT, Template

LABELS = ("PERSON", "ORG", "ADDRESS", "EMAIL", "PHONE", "CARD", "BANK", "NATIONAL_ID", "DOB", "SECRET", "IP")
NER_LABELS = ("PERSON", "ORG", "ADDRESS")


def _kind(ch: str) -> str:
    if ch.isspace():
        return "space"
    category = unicodedata.category(ch)
    if category[0] in "LNM":
        return "word"
    return "mark"


def tokenize(text: str, offset: int) -> list[tuple[str, int, int]]:
    tokens: list[tuple[str, int, int]] = []
    i = 0
    while i < len(text):
        kind = _kind(text[i])
        if kind == "space":
            i += 1
            continue
        if kind == "mark":
            tokens.append((text[i], offset + i, offset + i + 1))
            i += 1
            continue
        j = i + 1
        while j < len(text):
            if _kind(text[j]) == "word":
                j += 1
            elif text[j] in "'\N{RIGHT SINGLE QUOTATION MARK}" and j + 1 < len(text) and _kind(text[j + 1]) == "word":
                j += 2
            else:
                break
        tokens.append((text[i:j], offset + i, offset + j))
        i = j
    return tokens


@dataclass
class Value:
    text: str
    label: str | None = None
    subtype: str | None = None
    public: bool = False


@dataclass
class Context:
    template: Template
    region: Region
    sources: Sources
    split: str
    rng: random.Random

    def __post_init__(self) -> None:
        self.people: dict[str, Person] = {}
        self.cache: dict[str, Value] = {}
        self.hard: set[str] = set(self.template.hard)

    def person(self, slot: str) -> Person:
        if slot not in self.people:
            female = True if slot in self.template.female else None
            self.people[slot] = self.sources.person(female=female)
            if self.sources.spec.script != "Latin":
                self.hard.add("script")
        return self.people[slot]

    def word_person(self) -> Person:
        if "WN" not in self.people:
            female = self.rng.random() < 0.5
            given = self.rng.choice(hard.word_names(self.split, female))
            self.people["WN"] = self.sources.person(female=female, given=given)
            self.hard.add("word-name")
        return self.people["WN"]

    def value(self, slot: str) -> Value:
        if slot not in self.cache:
            self.cache[slot] = self._make(slot)
        return self.cache[slot]

    def _make(self, slot: str) -> Value:
        s, rng, region = self.sources, self.rng, self.region
        if slot in ("P1", "P2", "P3"):
            return Value(self.person(slot).full, "PERSON")
        if slot in ("P1g", "P2g", "P3g"):
            return Value(self.person(slot[:2]).given, "PERSON")
        if slot in ("P1f", "P2f", "P3f"):
            return Value(self.person(slot[:2]).family, "PERSON")
        if slot == "WN":
            return Value(self.word_person().full, "PERSON")
        if slot == "WNg":
            return Value(self.word_person().given, "PERSON")
        if slot in ("O1", "O2"):
            return Value(s.organisation(), "ORG")
        if slot == "PO":
            self.hard.add("person-org")
            pattern = rng.choice(hard.PERSON_ORG_PATTERNS)
            owner = s.person()
            text = pattern.format(g=owner.given, f=owner.family, f2=s.family())
            return Value(text, "ORG")
        if slot == "A1":
            return Value(self.value("A1n").text.replace("\n", ", "), "ADDRESS")
        if slot == "A1n":
            return Value(s.address().replace(", ", "\n").replace("، ", "\n"), "ADDRESS")
        if slot == "E1":
            owner = self.person("P1")
            latin = self.sources.spec.script == "Latin"
            return Value(values.email(rng, owner.given if latin else None, owner.family if latin else None), "EMAIL")
        if slot == "E2":
            return Value(values.email(rng, None, None), "EMAIL")
        if slot == "PH1":
            return Value(values.phone(rng, s.spec.phone_region), "PHONE")
        if slot == "CARD":
            return Value(values.card(rng), "CARD")
        if slot == "IBAN":
            return Value(values.iban(rng), "BANK", "IBAN")
        if slot in ("NID", "NIDL"):
            if "NID" not in self.cache:
                subtype, label, value = values.national_id(rng, region.id_packs)
                self.cache["NID"] = Value(value, "NATIONAL_ID", subtype)
                self.cache["NIDL"] = Value(label)
            return self.cache[slot]
        if slot == "DOB":
            return Value(values.dob(rng, region.date_order), "DOB")
        if slot == "SECRET":
            return Value(values.secret(rng), "SECRET")
        if slot == "IP":
            return Value(values.ip(rng), "IP")
        if slot == "CITY":
            return Value(s.city())
        if slot == "PUB":
            self.hard.add("public")
            return Value(rng.choice(hard.public_people(self.split)), "PERSON", public=True)
        if slot == "PUBORG":
            self.hard.add("public")
            return Value(rng.choice(hard.public_organisations(self.split)), "ORG", public=True)
        raise KeyError(f"unknown slot {slot} in {self.template.id}")


def render(template: Template, region: Region, sources: Sources, split: str, rng: random.Random) -> dict:
    context = Context(template, region, sources, split, rng)
    text = ""
    spans: list[dict] = []
    tokens: list[str] = []
    offsets: list[list[int]] = []
    tags: list[str] = []
    # Unlabelled places (a city on its own): training ignores their tokens
    # rather than teaching the model that a place is not one.
    places: list[dict] = []
    for i, part in enumerate(SLOT.split(template.text)):
        if i % 2 == 0:
            segment, value = part, None
        else:
            value = context.value(part)
            segment = value.text
            if template.lower and value.label in ("PERSON", "ORG", "ADDRESS"):
                segment = segment.lower()
                if segment != value.text:
                    context.hard.add("lowercase")
        start = len(text)
        text += segment
        for token, a, b in tokenize(segment, start):
            tokens.append(token)
            offsets.append([a, b])
            labelled = value is not None and value.label is not None
            tags.append(f"I-{value.label}" if labelled and value is not None else "O")
        if value is not None and value.label is not None and segment:
            span = {"start": start, "end": len(text), "label": value.label}
            if value.subtype is not None:
                span["subtype"] = value.subtype
            if value.public:
                span["public"] = True
            spans.append(span)
        elif part == "CITY" and i % 2 == 1 and segment:
            places.append({"start": start, "end": len(text)})
    # BIO: the first token of each span is B-.
    for span in spans:
        first = next(k for k, (a, _) in enumerate(offsets) if a >= span["start"])
        tags[first] = "B-" + span["label"]
    spec = sources.spec
    return {
        "split": split,
        "region": region.key,
        "locale": spec.key,
        "script": spec.script,
        "category": template.category,
        "template": template.id,
        "hard": sorted(context.hard),
        "text": text,
        "spans": spans,
        "places": places,
        "tokens": tokens,
        "offsets": offsets,
        "tags": tags,
    }
