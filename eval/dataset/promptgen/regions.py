"""Regions, their locales and where each locale's names, organisations and
addresses come from.

Python Faker supplies names for most locales. Where it has none for a
region (Singapore, English-speaking South Africa) the extension's own
word lists (extension/public/data, built from faker-js and licensed open
data, see extension/public/licenses/OPEN-DATA-CREDITS.txt) are used, and the
data card says so: the extension's dictionary name finder reads those
lists too, so scores on those locales may be optimistic. Arabic names come
from Faker's ar_SA (Faker has no Egyptian names); addresses for Nigeria,
Kenya, Ghana and Egypt are built here from city lists because Faker's are
English placeholders there.
"""
from __future__ import annotations

import json
import random
from dataclasses import dataclass, field
from pathlib import Path

from faker import Faker

from . import split as splits

ROOT = Path(__file__).resolve().parents[3]
WORDLISTS = ROOT / "extension" / "public" / "data"


@dataclass(frozen=True)
class LocaleSpec:
    """One way a region writes names: a Faker locale or an extension list."""

    key: str
    weight: float
    faker: str | None = None
    wordlist: str | None = None
    # How names, organisations and addresses are written.
    script: str = "Latin"
    family_first: bool = False
    romanised: bool = False
    address: str = "faker"  # faker | sg | za | africa | arabic | pinyin | han
    phone_region: str = "US"
    country: str = "US"
    cities: tuple[str, ...] = ()


@dataclass(frozen=True)
class Region:
    key: str
    name: str
    locales: tuple[LocaleSpec, ...]
    # National ID packs whose published examples fit the region.
    id_packs: tuple[str, ...] = ()
    date_order: str = "DMY"


NG_CITIES = ("Lagos", "Abuja", "Ibadan", "Kano", "Enugu", "Port Harcourt", "Benin City")
KE_CITIES = ("Nairobi", "Mombasa", "Kisumu", "Nakuru", "Eldoret")
GH_CITIES = ("Accra", "Kumasi", "Tamale", "Takoradi", "Cape Coast")
EG_CITIES_AR = ("القاهرة", "الإسكندرية", "الجيزة", "الأقصر", "أسوان")
CN_CITIES_PINYIN = ("Beijing", "Shanghai", "Shenzhen", "Chengdu", "Hangzhou", "Wuhan", "Nanjing")

REGIONS: tuple[Region, ...] = (
    Region("US", "United States", (LocaleSpec("en_US", 1, "en_US", phone_region="US", country="US"),), ("US",), "MDY"),
    Region("GB", "United Kingdom", (LocaleSpec("en_GB", 1, "en_GB", phone_region="GB", country="GB"),), ("GB", "GB_NHS")),
    Region(
        "CA",
        "Canada",
        (
            LocaleSpec("en_CA", 0.7, "en_CA", phone_region="CA", country="CA"),
            LocaleSpec("fr_CA", 0.3, "fr_CA", phone_region="CA", country="CA"),
        ),
        ("CA",),
        "MDY",
    ),
    Region("BR", "Brazil", (LocaleSpec("pt_BR", 1, "pt_BR", phone_region="BR", country="BR"),), ("BR",)),
    Region(
        "IN",
        "India",
        (
            LocaleSpec("en_IN", 0.8, "en_IN", phone_region="IN", country="IN"),
            LocaleSpec("hi_IN", 0.2, "hi_IN", script="Devanagari", phone_region="IN", country="IN"),
        ),
        ("IN",),
    ),
    Region(
        "CN",
        "China",
        (
            LocaleSpec("zh_CN", 0.5, "zh_CN", script="Han", family_first=True, address="han", phone_region="CN", country="CN"),
            LocaleSpec(
                "zh_CN-pinyin",
                0.5,
                "zh_CN",
                romanised=True,
                address="pinyin",
                phone_region="CN",
                country="CN",
                cities=CN_CITIES_PINYIN,
            ),
        ),
        ("CN",),
        "YMD",
    ),
    Region("SG", "Singapore", (LocaleSpec("en_SG", 1, wordlist="en_SG", address="sg", phone_region="SG", country="SG", cities=("Singapore",)),), ("SG",)),
    Region(
        "ZA",
        "South Africa",
        (
            LocaleSpec("en_ZA", 0.6, wordlist="en_ZA", address="za", phone_region="ZA", country="ZA"),
            LocaleSpec("zu_ZA", 0.4, "zu_ZA", phone_region="ZA", country="ZA"),
        ),
        ("ZA",),
        "YMD",
    ),
    Region("ES", "Spain", (LocaleSpec("es_ES", 1, "es_ES", phone_region="ES", country="ES"),), ("ES",)),
    Region("IT", "Italy", (LocaleSpec("it_IT", 1, "it_IT", phone_region="IT", country="IT"),), ("IT",)),
    Region("FR", "France", (LocaleSpec("fr_FR", 1, "fr_FR", phone_region="FR", country="FR"),), ("FR",)),
    Region("DE", "Germany", (LocaleSpec("de_DE", 1, "de_DE", phone_region="DE", country="DE"),), ("DE",)),
    Region(
        "AFRICA",
        "Africa (Nigeria, Kenya, Ghana, Egypt)",
        (
            LocaleSpec("en_NG", 0.2, "en_NG", address="africa", phone_region="NG", country="NG", cities=NG_CITIES),
            LocaleSpec("yo_NG", 0.15, "yo_NG", address="africa", phone_region="NG", country="NG", cities=NG_CITIES),
            LocaleSpec("ig_NG", 0.15, "ig_NG", address="africa", phone_region="NG", country="NG", cities=NG_CITIES),
            LocaleSpec("ha_NG", 0.15, "ha_NG", address="africa", phone_region="NG", country="NG", cities=NG_CITIES),
            LocaleSpec("en_KE", 0.15, "en_KE", address="africa", phone_region="KE", country="KE", cities=KE_CITIES),
            LocaleSpec("tw_GH", 0.1, "tw_GH", address="africa", phone_region="GH", country="GH", cities=GH_CITIES),
            LocaleSpec("ar_EG", 0.1, "ar_SA", script="Arabic", address="arabic", phone_region="EG", country="EG", cities=EG_CITIES_AR),
        ),
        ("ZA",),
    ),
    Region(
        "SEA",
        "Southeast Asia (Indonesia, Vietnam, Thailand)",
        (
            LocaleSpec("id_ID", 0.4, "id_ID", phone_region="ID", country="ID"),
            LocaleSpec("vi_VN", 0.35, "vi_VN", family_first=True, phone_region="VN", country="VN"),
            LocaleSpec("th_TH", 0.25, "th_TH", script="Thai", phone_region="TH", country="TH"),
        ),
        ("SG",),
    ),
)

REGION_KEYS = tuple(region.key for region in REGIONS)

ORG_KINDS = ("Consulting", "Logistics", "Health", "Media", "Partners", "Labs", "Studios", "Group", "Holdings", "Services")
STREET_TYPES = ("Street", "Road", "Close", "Crescent", "Avenue", "Lane")
ARABIC_ORG_WORDS = ("شركة", "للتجارة", "مجموعة", "شارع")


def _register_structural() -> None:
    """Street types, legal forms and other fixed words of every locale."""
    for region in REGIONS:
        for spec in region.locales:
            if spec.faker is not None:
                fake = Faker(spec.faker)
                for provider in fake.providers:
                    for name in dir(provider):
                        if any(k in name for k in ("suffix", "prefix", "street_type", "secondary")):
                            value = getattr(provider, name, None)
                            if not callable(value):
                                splits.add_structural(value)
            if spec.wordlist is not None:
                data = _wordlist(spec.wordlist)
                splits.add_structural(data["legal"])
                splits.add_structural(data["streetTypes"])
    splits.add_structural(ORG_KINDS)
    splits.add_structural(STREET_TYPES)
    splits.add_structural(ARABIC_ORG_WORDS)


_WORDLISTS: dict[str, dict] = {}


def _wordlist(name: str) -> dict:
    if name not in _WORDLISTS:
        _WORDLISTS[name] = json.loads((WORDLISTS / f"{name}.json").read_text(encoding="utf-8"))
    return _WORDLISTS[name]


_register_structural()

MAX_TRIES = 5000
VALIDATION_OWN_TRIES = 400


class NoValueError(RuntimeError):
    """A locale has no value left for a split (pool too small)."""


@dataclass
class Person:
    given: str
    family: str
    full: str
    female: bool


@dataclass
class Sources:
    """Draws one locale's values for one split, all in that split."""

    spec: LocaleSpec
    split: str
    rng: random.Random
    fake: Faker | None = field(default=None)

    def __post_init__(self) -> None:
        if self.spec.faker is not None:
            self.fake = Faker(self.spec.faker)
            self.fake.seed_instance(self.rng.getrandbits(64))

    # Drawing with the split rule.

    def _draw(self, make, named: bool = False):
        """A value whose name words are all in this split; `named`: it must
        have one (a street made only of structural words is not a street
        name of either split)."""
        # Validation prefers its own words; where a locale's list has none
        # it may take training words (never evaluation ones).
        own_tries = VALIDATION_OWN_TRIES if self.split == "validation" else MAX_TRIES
        for _ in range(own_tries):
            value = make()
            if named and not splits.name_words(value):
                continue
            if splits.fits(value, self.split):
                return value
        if self.split == "validation":
            for _ in range(MAX_TRIES):
                value = make()
                if named and not splits.name_words(value):
                    continue
                if splits.fits_any(value, ("validation", "train")):
                    return value
        raise NoValueError(f"{self.spec.key}: no value for {self.split}")

    def _given(self, female: bool) -> str:
        if self.spec.wordlist is not None:
            lists = _wordlist(self.spec.wordlist)["given"]
            pool = lists["female" if female else "male"] + lists["neutral"]
            return self._draw(lambda: self.rng.choice(pool))
        assert self.fake is not None
        method = self.fake.first_name_female if female else self.fake.first_name_male
        return self._draw(method)

    def _family(self) -> str:
        if self.spec.wordlist is not None:
            pool = _wordlist(self.spec.wordlist)["family"]["any"]
            return self._draw(lambda: self.rng.choice(pool))
        assert self.fake is not None
        return self._draw(self.fake.last_name)

    def family(self) -> str:
        return self._family()

    def person(self, female: bool | None = None, given: str | None = None) -> Person:
        if female is None:
            female = self.rng.random() < 0.5
        if self.spec.romanised:
            assert self.fake is not None
            full = self._draw(self.fake.romanized_name)
            parts = full.split()
            return Person(parts[0], parts[-1], full, female)
        first = given if given is not None else self._given(female)
        last = self._family()
        if self.spec.family_first:
            joiner = "" if self.spec.script == "Han" else " "
            return Person(first, last, f"{last}{joiner}{first}", female)
        return Person(first, last, f"{first} {last}", female)

    def city(self) -> str:
        if self.spec.cities:
            return self.rng.choice(self.spec.cities)
        if self.spec.wordlist is not None:
            return self.rng.choice(_wordlist(self.spec.wordlist)["localities"])
        assert self.fake is not None
        return self._faker_city(self.fake)

    def _faker_city(self, fake: Faker) -> str:
        # Some locales build their city list from a set, whose order changes
        # from process to process: draw from a sorted copy instead.
        for provider in fake.providers:
            cities = getattr(provider, "cities", None)
            if isinstance(cities, (list, tuple)) and cities and "address" in type(provider).__module__:
                if not hasattr(self, "_cities"):
                    self._cities = sorted(set(cities))
                return self.rng.choice(self._cities)
        return fake.city()

    def organisation(self) -> str:
        roll = self.rng.random()
        if self.spec.script == "Arabic":
            family = self._family()
            return self.rng.choice((f"شركة {family}", f"{family} للتجارة", f"مجموعة {family}"))
        if self.spec.romanised or self.spec.wordlist is not None or roll < 0.4:
            legal = (
                _wordlist(self.spec.wordlist)["legal"]
                if self.spec.wordlist is not None
                else ("Ltd", "Group", "Partners", "LLC")
            )
            family = self.person().family if self.spec.romanised else self._family()
            kind = self.rng.choice(ORG_KINDS)
            return self.rng.choice((f"{family} {kind}", f"{family} {kind} {self.rng.choice(legal)}", f"{family} & {self.person().family if self.spec.romanised else self._family()}"))
        assert self.fake is not None
        return self._draw(self.fake.company)

    def address(self) -> str:
        """An address on one line, parts joined by ", "."""
        number = str(self.rng.randint(1, 240))
        kind = self.spec.address
        if kind == "sg":
            data = _wordlist("en_SG")
            street = self._draw(lambda: f"{self.rng.choice(data['streets'])} {self.rng.choice(data['streetTypes'])}", named=True)
            return f"{number} {street}, Singapore {self.rng.randint(100000, 829999)}"
        if kind == "za":
            data = _wordlist("en_ZA")
            street = f"{self._family()} {self.rng.choice(data['streetTypes'][:12])}"
            return f"{number} {street}, {self.city()}, {self.rng.randint(1000, 9999)}"
        if kind in ("africa", "pinyin"):
            if kind == "pinyin":
                assert self.fake is not None
                name = self._draw(lambda: self.fake.romanized_name().split()[-1])
            else:
                name = self._family()
            return f"{number} {name} {self.rng.choice(STREET_TYPES)}, {self.city()}"
        if kind == "han":
            assert self.fake is not None
            road = self.rng.choice(("路", "街", "大道"))
            return f"{self._faker_city(self.fake)}{self._family()}{road}{number}号"
        if kind == "arabic":
            return f"{number} شارع {self._family()}، {self.city()}"
        assert self.fake is not None
        fake = self.fake

        street = self._draw(lambda: fake.street_address().replace("\n", ", "), named=True)
        return f"{street}, {self._postcode_city(fake)}"

    def _postcode_city(self, fake: Faker) -> str:
        city = self._faker_city(fake)
        code = fake.postcode()
        if self.spec.country in ("US", "CA", "GB", "IN", "CN", "ZA", "TH", "ID"):
            return f"{city} {code}"
        return f"{code} {city}"
