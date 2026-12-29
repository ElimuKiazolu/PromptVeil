"""Keeps the evaluation and training splits apart by name.

Every word of a PERSON or ORG value, and every word of an ADDRESS's street,
belongs to exactly one split by a keyed hash of its folded form, so no name
word of one split appears in another. Structural words (street types,
legal forms, kind words, titles, particles) are shared on purpose: they are
the same in every real prompt.
"""
from __future__ import annotations

import hashlib
import re
import unicodedata

SPLITS = ("eval", "validation", "train")

# Of the hash's first byte modulo 8: 0 and 4 evaluation (one word in four,
# as before the validation split existed, so the evaluation split did not
# change), 1 validation (one in eight), the rest training.
SHARES = 8
EVAL_BUCKETS = (0, 4)
VALIDATION_BUCKETS = (1,)

_WORD = re.compile(r"[^\W\d_]+(?:['\N{RIGHT SINGLE QUOTATION MARK}][^\W\d_]+)*")

STRUCTURAL: set[str] = set()


def fold(word: str) -> str:
    return unicodedata.normalize("NFKC", word).casefold()


def bucket(word: str) -> str:
    digest = hashlib.sha256(("pv-split/1\0" + fold(word)).encode("utf-8")).digest()
    share = digest[0] % SHARES
    if share in EVAL_BUCKETS:
        return "eval"
    if share in VALIDATION_BUCKETS:
        return "validation"
    return "train"


def words(value: str) -> list[str]:
    return _WORD.findall(value)


def name_words(value: str) -> list[str]:
    """The words of a value that the split rule covers."""
    return [w for w in words(value) if fold(w) not in STRUCTURAL]


def fits(value: str, split: str) -> bool:
    return all(bucket(w) == split for w in name_words(value))


def fits_any(value: str, allowed: tuple[str, ...]) -> bool:
    return all(bucket(w) in allowed for w in name_words(value))


def add_structural(items: object) -> None:
    """Adds every word of a list or dict of strings to the structural set."""
    if isinstance(items, dict):
        items = list(items.keys())
    if not isinstance(items, (list, tuple, set, frozenset)):
        return
    for item in items:
        if isinstance(item, str):
            for w in words(item):
                STRUCTURAL.add(fold(w))


add_structural(
    """
    street st road rd avenue ave lane ln drive dr close crescent court ct way
    place pl square sq terrace grove gardens park hill row walk mews parade
    boulevard blvd highway hwy suite apt apartment unit flat floor block blk
    lot building studio village estate cove view trail rue avenue allée chemin
    impasse boulevard quai place via viale piazza corso vicolo largo calle
    avenida plaza paseo camino carrer rua travessa alameda praça rodovia
    straße strasse weg gasse allee platz ring damm ufer jalan gang jl
    đường phố ngõ hẻm khóm ถนน ซอย ถ ซ street road umgwaqo
    ltd limited llc llp lp plc inc corp corporation co company group holdings
    pty pvt private gmbh ag kg ohg ug se sa sas sarl s.a.r.l srl spa s.p.a sl
    s.l nv bv oy ab as kk cc tbk pt cv ud persero ltda me eireli s/a
    foundation trust partners associates brothers sons and & of the de la le
    du des di del della da do dos das van von der den zu y e und et
    university college school hospital clinic bank council institute centre
    center society union agency services solutions consulting logistics
    technologies technology systems labs studios media health care capital
    mr mrs ms miss mx dr prof sir dame
    no nr numero número km rt rw kav blok lt ln gg moch hos h kel kec
    số ngõ tổ ấp xã phường quận huyện thành phố tp khu tầng
    piso puerta bajo escalera interno scala appartamento edificio bloco casa
    apto sala quadra lote conjunto setor
    etage
    """.split()
)
