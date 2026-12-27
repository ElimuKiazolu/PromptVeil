"""Values of the rule types (for evaluation only; the model is trained on
PERSON, ORG and ADDRESS).

Sources, chosen so the extension's detector reads them as real values (it
skips published test cards, fiction phone ranges and documentation IP
ranges on purpose):
- PHONE: libphonenumber's example numbers per region (published metadata,
  via phonenumbers), written in national, international and E.164 form.
- NATIONAL_ID: published checksum-valid examples (tests/fixtures/
  identities.json and the documented examples recorded with each pack).
- BANK: IBAN registry example IBANs (SWIFT), checked with mod 97.
- CARD: random brand-valid Luhn numbers made from the seed (never a
  published test number, which the detector skips).
- SECRET: random tokens in vendor formats the detector knows.
- IP: random public IPv4 addresses (no private, reserved or documentation
  range).
- EMAIL: reserved example domains only (RFC 2606).
- DOB: random dates 1940-2005, written in the region's order.
"""
from __future__ import annotations

import random
import string
import unicodedata

import phonenumbers
from phonenumbers import PhoneNumberFormat, PhoneNumberType

NATIONAL_IDS: dict[str, tuple[tuple[str, str, tuple[str, ...]], ...]] = {
    # pack: (subtype, label word, values)
    "US": (("US_SSN", "SSN", ("536-90-4399", "536904399")),),
    "GB": (("UK_NINO", "NI number", ("AB 12 34 56 C", "AB123456C")),),
    "GB_NHS": (("UK_NHS", "NHS number", ("943 476 5919", "9434765919")),),
    "IN": (("IN_AADHAAR", "Aadhaar number", ("9999 9999 0019", "999999990019")),),
    "BR": (("BR_CPF", "CPF", ("390.533.447-05", "39053344705")),),
    "DE": (("DE_TAXID", "Steuer-ID", ("65929970489", "36 574 261 809")),),
    "FR": (("FR_NIR", "numéro de sécurité sociale", ("2 91 01 75 018 002 68",)),),
    "ZA": (("ZA_ID", "ID number", ("9807055009087", "980705 5009 087")),),
    "SG": (("SG_NRIC", "NRIC", ("S1234567D",)),),
    "CN": (("CN_RIC", "resident ID", ("11010519491231002X",)),),
    "CA": (("CA_SIN", "SIN", ("123 456 782", "123-456-782")),),
    "ES": (("ES_DNI", "DNI", ("12345678Z", "54362315-K")), ("ES_DNI", "NIE", ("X1234567L", "X2482300W"))),
    "IT": (("IT_CF", "codice fiscale", ("RCCMNL83S18D969H", "CNTCHR83T41D969D", "RSSMRA85T10A562S")),),
}

# IBAN registry examples (SWIFT IBAN Registry), per country.
IBANS = (
    "GB82WEST12345698765432",
    "DE89370400440532013000",
    "FR1420041010050500013M02606",
    "ES9121000418450200051332",
    "IT60X0542811101000000123456",
    "BR1800360305000010009795493C1",
    "NL91ABNA0417164300",
    "BE68539007547034",
    "CH9300762011623852957",
    "AT611904300234573201",
    "PL61109010140000071219812874",
    "IE29AIBK93115212345678",
    "PT50000201231234567890154",
    "SA0380000000608010167519",
    "EG380019000500000000263180002",
)


def iban_ok(iban: str) -> bool:
    moved = iban[4:] + iban[:4]
    digits = "".join(str(int(c, 36)) for c in moved)
    return int(digits) % 97 == 1


VALID_IBANS = tuple(i for i in IBANS if iban_ok(i))


def iban(rng: random.Random) -> str:
    value = rng.choice(VALID_IBANS)
    if rng.random() < 0.5:
        return " ".join(value[i : i + 4] for i in range(0, len(value), 4))
    return value


def luhn_digit(payload: str) -> str:
    total = 0
    for i, ch in enumerate(reversed(payload)):
        d = int(ch)
        if i % 2 == 0:
            d *= 2
            if d > 9:
                d -= 9
        total += d
    return str((10 - total % 10) % 10)


def card(rng: random.Random) -> str:
    brand = rng.choice(("visa", "mastercard", "amex"))
    if brand == "visa":
        payload = "4" + "".join(rng.choice(string.digits) for _ in range(14))
    elif brand == "mastercard":
        payload = str(rng.randint(51, 55)) + "".join(rng.choice(string.digits) for _ in range(13))
    else:
        payload = rng.choice(("34", "37")) + "".join(rng.choice(string.digits) for _ in range(12))
    number = payload + luhn_digit(payload)
    style = rng.random()
    if brand == "amex":
        return f"{number[:4]} {number[4:10]} {number[10:]}" if style < 0.5 else number
    if style < 0.4:
        return " ".join(number[i : i + 4] for i in range(0, 16, 4))
    if style < 0.6:
        return "-".join(number[i : i + 4] for i in range(0, 16, 4))
    return number


_PHONES: dict[str, list[str]] = {}


def _fictional(number: phonenumbers.PhoneNumber) -> bool:
    """NANP 555-01xx: reserved for fiction, skipped by the detector."""
    national = str(number.national_number)
    return number.country_code == 1 and national[3:6] == "555" and "0100" <= national[6:] <= "0199"


def _phone_forms(region: str) -> list[str]:
    if region not in _PHONES:
        forms: list[str] = []
        kinds = (PhoneNumberType.MOBILE, PhoneNumberType.FIXED_LINE, PhoneNumberType.TOLL_FREE)
        for kind in kinds:
            number = phonenumbers.example_number_for_type(region, kind)
            if number is None or _fictional(number):
                continue
            for fmt in (PhoneNumberFormat.NATIONAL, PhoneNumberFormat.INTERNATIONAL, PhoneNumberFormat.E164):
                forms.append(phonenumbers.format_number(number, fmt))
        # NANP: the US example numbers are all fiction or toll-free, so
        # Canada's (the same plan) are added.
        if region == "US":
            forms.extend(_phone_forms("CA"))
        if not forms:
            raise ValueError(f"no example number for {region}")
        _PHONES[region] = forms
    return _PHONES[region]


def phone(rng: random.Random, region: str) -> str:
    return rng.choice(_phone_forms(region))


def national_id(rng: random.Random, packs: tuple[str, ...]) -> tuple[str, str, str]:
    """(subtype, label word, value)."""
    options = [(sub, label, value) for pack in packs for sub, label, values in NATIONAL_IDS[pack] for value in values]
    return rng.choice(options)


_B62 = string.ascii_letters + string.digits


def secret(rng: random.Random) -> str:
    kind = rng.randrange(5)
    pick = lambda alphabet, n: "".join(rng.choice(alphabet) for _ in range(n))  # noqa: E731
    if kind == 0:
        return "AKIA" + pick(string.ascii_uppercase + "234567", 16)
    if kind == 1:
        return "ghp_" + pick(_B62, 36)
    if kind == 2:
        return "AIza" + pick(_B62 + "_-", 35)
    if kind == 3:
        return "sk-" + pick(_B62, 48)
    return "xoxb-" + "-".join(pick(string.digits, 12) for _ in range(2)) + "-" + pick(_B62, 24)


def ip(rng: random.Random) -> str:
    while True:
        a = rng.randint(1, 223)
        b, c, d = rng.randint(0, 255), rng.randint(0, 255), rng.randint(1, 254)
        if a in (10, 127, 0, 100, 169, 172, 192, 198, 203) or (a == 100 and 64 <= b < 128):
            continue
        return f"{a}.{b}.{c}.{d}"


MONTHS = ("January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December")


def dob(rng: random.Random, order: str) -> str:
    year = rng.randint(1940, 2005)
    month = rng.randint(1, 12)
    day = rng.randint(1, 28)
    written = rng.random() < 0.35
    if order == "MDY":
        return f"{MONTHS[month - 1]} {day}, {year}" if written else f"{month:02d}/{day:02d}/{year}"
    if order == "YMD":
        return f"{year}-{month:02d}-{day:02d}"
    return f"{day} {MONTHS[month - 1]} {year}" if written else f"{day:02d}/{month:02d}/{year}"


def ascii_fold(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(c for c in decomposed if c.isascii() and (c.isalnum() or c in "-"))


DOMAINS = ("example.com", "example.org", "example.net")
ROLES = ("info", "office", "accounts", "support", "hello", "team")


def email(rng: random.Random, given: str | None, family: str | None) -> str:
    domain = rng.choice(DOMAINS)
    g = ascii_fold(given or "").lower()
    f = ascii_fold(family or "").lower()
    if not g or not f:
        return f"{rng.choice(ROLES)}{rng.randint(1, 99)}@{domain}"
    local = rng.choice((f"{g}.{f}", f"{g[0]}{f}", f"{g}_{f}", f"{g}{f}{rng.randint(1, 99)}"))
    return f"{local}@{domain}"
