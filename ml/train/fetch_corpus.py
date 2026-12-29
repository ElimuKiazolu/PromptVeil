"""Fetch the vocabulary corpus: Tatoeba sentences in the languages PromptVeil's
users are expected to write, used only to choose which tokens of a
multilingual vocabulary the pruned model keeps (prune_vocab.py).

Nothing here is trained on, committed or shipped: the downloads and the
sampled sentences stay in ml/train/out/corpus/ (gitignored). Only the list of
kept token strings ends up in the model's vocabulary.

Source: Tatoeba (https://tatoeba.org), per-language sentence exports
(https://downloads.tatoeba.org/exports/per_language/), CC BY 2.0 FR. Checksums
and retrieval dates are pinned in corpus-sources.json; a download whose
checksum differs is refused unless run with --update (the exports change
weekly), which records the new checksum and date.

Per language a seeded sample of at most SENTENCES sentences is written to
out/corpus/<code>.txt, one per line.

Usage (Python 3, standard library only):
    python -I ml/train/fetch_corpus.py [--update]
"""

from __future__ import annotations

import bz2
import datetime
import hashlib
import json
import pathlib
import random
import sys
import urllib.request

HERE = pathlib.Path(__file__).resolve().parent
SOURCES = HERE / "corpus-sources.json"
OUT = HERE / "out" / "corpus"
SENTENCES = 20000
SEED = "pv-vocab-corpus/1"
BASE = "https://downloads.tatoeba.org/exports/per_language"


def download(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "eval-fetch"})
    with urllib.request.urlopen(request, timeout=600) as response:
        return response.read()


def main() -> int:
    update = "--update" in sys.argv[1:]
    sources = json.loads(SOURCES.read_text(encoding="utf-8"))
    OUT.mkdir(parents=True, exist_ok=True)
    changed = False
    for entry in sources["files"]:
        code = entry["code"]
        url = f"{BASE}/{code}/{code}_sentences.tsv.bz2"
        raw = OUT / f"{code}_sentences.tsv.bz2"
        if raw.exists():
            data = raw.read_bytes()
        else:
            print(f"downloading {url}", flush=True)
            data = download(url)
            raw.write_bytes(data)
        digest = hashlib.sha256(data).hexdigest()
        if digest != entry.get("sha256"):
            if not update:
                print(f"{code}: checksum {digest} differs from the pinned one; rerun with --update after review", file=sys.stderr)
                return 1
            entry["sha256"] = digest
            entry["size"] = len(data)
            entry["retrieved"] = datetime.date.today().isoformat()
            changed = True
        rows = []
        for line in bz2.decompress(data).decode("utf-8").splitlines():
            parts = line.split("\t")
            if len(parts) >= 3 and parts[0].isdigit() and parts[2].strip():
                rows.append((int(parts[0]), parts[2].strip()))
        rows.sort()
        rng = random.Random(f"{SEED}:{code}")
        picked = rows if len(rows) <= SENTENCES else sorted(rng.sample(rows, SENTENCES))
        (OUT / f"{code}.txt").write_text("\n".join(text for _, text in picked) + "\n", encoding="utf-8", newline="\n")
        print(f"{code}: {len(picked)} of {len(rows)} sentences", flush=True)
    if changed:
        SOURCES.write_text(json.dumps(sources, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
        print("corpus-sources.json updated")
    return 0


if __name__ == "__main__":
    sys.exit(main())
