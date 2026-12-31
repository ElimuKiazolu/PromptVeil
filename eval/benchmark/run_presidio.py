"""Microsoft Presidio on the benchmark's inputs (P13), default settings.

    python run_presidio.py --inputs <inputs> --out <predictions> [--sets eval,probe,conll,crypto] [--limit N]

`AnalyzerEngine()` as Presidio's documentation sets it up: the default NLP
engine (spaCy en_core_web_lg), every predefined recognizer, language "en",
no score threshold and no entity filter (the defaults of `analyze`). Every
result is written with its score; the scorer uses them all (the default)
and reports a 0.5 cut as a sensitivity check.

Writes <out>/presidio/{set}.jsonl (id, ms, spans: start, end, type, score;
code-point offsets) and meta.json (versions, the spaCy model, the
recognizers and entities the default engine supports). No prompt text is
written.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import platform
import sys
import time
from importlib.metadata import version
from pathlib import Path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--inputs", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--sets", default="eval,probe,conll,crypto")
    parser.add_argument("--limit", type=int)
    args = parser.parse_args(argv)

    from presidio_analyzer import AnalyzerEngine

    engine = AnalyzerEngine()
    out = args.out / "presidio"
    out.mkdir(parents=True, exist_ok=True)
    # Warm-up (not timed).
    engine.analyze(text="Please write to Dana Whitfield at dana.whitfield@example.com.", language="en")
    counts = {}
    for name in args.sets.split(","):
        data = (args.inputs / f"{name}.jsonl").read_bytes()
        records = [json.loads(line) for line in data.decode("utf-8").splitlines()]
        if args.limit:
            records = records[: args.limit]
        lines = []
        for record in records:
            begin = time.perf_counter()
            results = engine.analyze(text=record["text"], language="en")
            ms = (time.perf_counter() - begin) * 1000
            spans = [{"start": r.start, "end": r.end, "type": r.entity_type, "score": round(float(r.score), 4)} for r in results]
            spans.sort(key=lambda s: (s["start"], s["end"], s["type"]))
            lines.append(json.dumps({"id": record["id"], "ms": round(ms, 3), "spans": spans}, sort_keys=True))
        (out / f"{name}.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")
        counts[name] = {"prompts": len(records), "inputSha256": hashlib.sha256(data).hexdigest()}
        print(f"presidio {name}: {len(records)} prompts", flush=True)

    nlp = engine.nlp_engine
    spacy_models = []
    for language, model in getattr(nlp, "nlp", {}).items():
        meta = getattr(model, "meta", {})
        spacy_models.append({"language": language, "name": f"{meta.get('lang')}_{meta.get('name')}", "version": meta.get("version")})
    recognizers = sorted(
        (
            {"name": r.name, "entities": sorted(r.supported_entities), "language": r.supported_language}
            for r in engine.registry.get_recognizers(language="en", all_fields=True)
        ),
        key=lambda r: (r["name"], r["entities"]),
    )
    meta = {
        "tool": "presidio",
        "packages": {p: version(p) for p in ("presidio-analyzer", "spacy", "en-core-web-lg")},
        "spacyModels": spacy_models,
        "settings": "AnalyzerEngine() defaults; analyze(text, language='en'), no score threshold, all entities",
        "supportedEntities": sorted(engine.get_supported_entities(language="en")),
        "recognizers": recognizers,
        "prompts": counts,
        "python": platform.python_version(),
        "machine": {"platform": platform.platform(), "processor": platform.processor()},
    }
    (out / "meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
