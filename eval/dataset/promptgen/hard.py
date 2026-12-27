"""Hard cases: given names that are ordinary English words, organisations
named after people, and public figures.

Public figures come from the extension's Wikidata extract
(extension/opendata/public-names/public-names.json, CC0; see
extension/opendata/sources.json): people with at least 100 Wikipedia
sitelinks, written in plain letters. Well-known organisations are a fixed
list of companies and institutions (Wikidata's list at that level holds
religions, movements and armed groups, which do not fit neutral prompts).
Both are labelled PERSON or ORG with `public: true`, since PromptVeil keeps
well-known public names by design and scores can be given with and
without them.
"""
from __future__ import annotations

import json
import re
from functools import cache
from pathlib import Path

from . import split as splits

ROOT = Path(__file__).resolve().parents[3]
PUBLIC = ROOT / "extension" / "opendata" / "public-names" / "public-names.json"

# Given names that are also ordinary words (each split gets its own share).
WORD_NAMES_FEMALE = (
    "Hope", "Grace", "Rose", "Faith", "Joy", "Dawn", "Summer", "April", "June", "Iris", "Ivy", "Holly",
    "Penny", "Ruby", "Amber", "Jade", "Crystal", "Daisy", "Lily", "Heather", "Hazel", "Pearl", "Destiny",
    "Precious", "Blessing", "Patience", "Charity", "Mercy", "Autumn", "Sky", "Willow", "Violet", "Ginger",
    "Honey", "Melody", "Harmony", "Bliss", "Sunny", "Star",
)
WORD_NAMES_MALE = (
    "Mark", "Will", "Bill", "Pat", "Jack", "Frank", "Sandy", "Bob", "Rob", "Ray", "Robin", "Drew", "Chase",
    "Hunter", "Gene", "Miles", "Wade", "Grant", "Dean", "Rusty", "Gift", "Chance", "Noble", "Sunday",
    "Earl", "Guy", "Art", "Bud", "Cliff", "Clay", "Rocky", "Reed", "Glen", "Lance", "Major", "Price",
    "Royal", "Sterling", "Victor",
)

PERSON_ORG_PATTERNS = (
    "{f} & Sons",
    "{g} {f} Foundation",
    "{f} Brothers Ltd",
    "The {g} {f} Trust",
    "{f} & {f2} LLP",
    "{g} {f} Ltd",
    "{f} Family Office",
    "{g} {f} Memorial Hospital",
)

# The patterns' own words are shared by both splits.
splits.add_structural([re.sub(r"\{[a-z0-9]+\}", " ", p) for p in PERSON_ORG_PATTERNS])

PUBLIC_MIN_SITELINKS = 100
_PLAIN = re.compile(r"^[A-Z][a-z]+(?: [A-Z][a-z]+){1,2}$")


def word_names(split: str, female: bool) -> list[str]:
    pool = WORD_NAMES_FEMALE if female else WORD_NAMES_MALE
    return [name for name in pool if splits.bucket(name) == split]


@cache
def _public() -> dict:
    return json.loads(PUBLIC.read_text(encoding="utf-8"))


def public_people(split: str) -> list[str]:
    return sorted(
        name
        for name, sitelinks, *_ in _public()["people"]
        if sitelinks >= PUBLIC_MIN_SITELINKS and _PLAIN.match(name) and splits.fits(name, split)
    )


PUBLIC_ORGANISATIONS = (
    "Microsoft", "Google", "Apple", "Amazon", "Samsung", "Toyota", "Siemens", "Nestle", "Unilever",
    "BBC", "UNICEF", "World Health Organization", "Red Cross", "Oxfam", "Tesla", "Netflix", "Spotify",
    "IKEA", "Volkswagen", "Airbus", "Boeing", "Sony", "Nintendo", "Huawei", "Alibaba", "Tencent",
    "Infosys", "Tata Motors", "Reliance Industries", "Petrobras", "Vale", "Shoprite", "Safaricom",
    "MTN Group", "Dangote Group", "Grab", "Shopee", "DBS Bank", "Singapore Airlines", "Lufthansa",
    "Air France", "Renault", "Ferrari", "Fiat", "Zara", "Santander", "Telefonica", "Barclays", "HSBC",
    "Vodafone", "Shell", "Unesco", "Interpol", "NASA", "European Space Agency", "Wikipedia",
)


def public_organisations(split: str) -> list[str]:
    return sorted(name for name in PUBLIC_ORGANISATIONS if splits.fits(name, split))
