"""Fetch Tatoeba sentences for the dictionary-name false-positive check.

Evaluation only: the raw downloads and the extracted sentences stay in
ml/calibration/tatoeba/ (gitignored), are never committed and never ship.

Source: Tatoeba (https://tatoeba.org), per-language sentence exports
(https://downloads.tatoeba.org/exports/per_language/), licensed CC BY 2.0 FR
(https://creativecommons.org/licenses/by/2.0/fr/). Sources, retrieval dates
and SHA-256 checksums are pinned in tatoeba-sources.json; a download whose
checksum differs is refused unless run with --update (Tatoeba exports change
weekly), which records the new checksum and date.

For each language the first SENTENCES sentences by sentence ID are written to
tatoeba/<code>.txt, one per line.

Usage (Python 3, standard library only):
    python -I ml/calibration/fetch_tatoeba.py [--update]
"""

from __future__ import annotations

import bz2
import datetime
import hashlib
import json
import pathlib
import sys
import urllib.request

HERE = pathlib.Path(__file__).resolve().parent
SOURCES = HERE / "tatoeba-sources.json"
OUT = HERE / "tatoeba"
SENTENCES = 5000
BASE = "https://downloads.tatoeba.org/exports/per_language"


def download(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "eval-fetch"})
    with urllib.request.urlopen(request, timeout=300) as response:
        return response.read()


def main() -> int:
    update = "--update" in sys.argv[1:]
    sources = json.loads(SOURCES.read_text(encoding="utf-8"))
    OUT.mkdir(exist_ok=True)
    changed = False
    for entry in sources["files"]:
        code = entry["code"]
        url = f"{BASE}/{code}/{code}_sentences.tsv.bz2"
        raw = OUT / f"{code}_sentences.tsv.bz2"
        if raw.exists():
            data = raw.read_bytes()
        else:
            print(f"downloading {url}")
            data = download(url)
            raw.write_bytes(data)
        digest = hashlib.sha256(data).hexdigest()
        if digest != entry.get("sha256"):
            if not update:
                print(
                    f"{code}: checksum {digest} differs from the pinned one; "
                    "rerun with --update after review",
                    file=sys.stderr,
                )
                return 1
            entry["sha256"] = digest
            entry["size"] = len(data)
            entry["retrieved"] = datetime.date.today().isoformat()
            changed = True
        rows = []
        for line in bz2.decompress(data).decode("utf-8").splitlines():
            parts = line.split("\t")
            if len(parts) >= 3 and parts[0].isdigit():
                rows.append((int(parts[0]), parts[2].strip()))
        rows.sort()
        picked = [text for _, text in rows[:SENTENCES] if text]
        (OUT / f"{code}.txt").write_text("\n".join(picked) + "\n", encoding="utf-8")
        print(f"{code}: {len(picked)} sentences")
    if changed:
        SOURCES.write_text(json.dumps(sources, indent=2) + "\n", encoding="utf-8")
        print("tatoeba-sources.json updated")
    return 0


if __name__ == "__main__":
    sys.exit(main())
