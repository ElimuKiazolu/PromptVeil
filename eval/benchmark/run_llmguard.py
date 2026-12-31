"""LLM Guard's Anonymize input scanner on the benchmark's inputs (P13),
default settings.

    python run_llmguard.py --inputs <inputs> --out <predictions> [--sets eval,probe,conll,crypto] [--limit N]

`Anonymize(Vault())` with every default (its recognizer configuration and
model, entity types, threshold, language "en", no faker). The scanner's
public output is the sanitised prompt with placeholders
("[REDACTED_<TYPE>_<n>]") and the vault's (placeholder, value) pairs; the
spans are recovered by walking the prompt and the sanitised text together
(each literal part must match the prompt exactly, each placeholder's value
must follow it). A prompt where that fails is marked "unaligned" and
counted in meta.json. The vault is emptied before each prompt (a fresh
conversation).

Writes <out>/llmguard/{set}.jsonl (id, ms, spans: start, end, type;
code-point offsets; unaligned) and meta.json. No prompt text is written.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import platform
import re
import sys
import time
from importlib.metadata import version
from pathlib import Path

PLACEHOLDER = re.compile(r"\[REDACTED_([A-Z_]+?)_(\d+)\]")


def spans_of(text: str, sanitized: str, values: dict[str, str]) -> tuple[list[dict], bool]:
    spans: list[dict] = []
    at = 0
    last = 0
    for match in PLACEHOLDER.finditer(sanitized):
        literal = sanitized[last : match.start()]
        if not text.startswith(literal, at):
            return spans, False
        at += len(literal)
        value = values.get(match.group(0))
        if value is None or not text.startswith(value, at):
            return spans, False
        spans.append({"start": at, "end": at + len(value), "type": match.group(1)})
        at += len(value)
        last = match.end()
    return spans, text[at:] == sanitized[last:]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--inputs", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--sets", default="eval,probe,conll,crypto")
    parser.add_argument("--limit", type=int)
    args = parser.parse_args(argv)

    from llm_guard.input_scanners import Anonymize
    from llm_guard.vault import Vault

    vault = Vault()
    scanner = Anonymize(vault)

    def scan(text: str) -> tuple[str, dict[str, str]]:
        for item in list(vault.get()):
            vault.remove(item)
        sanitized, _valid, _risk = scanner.scan(text)
        return sanitized, {placeholder: value for placeholder, value in vault.get()}

    out = args.out / "llmguard"
    out.mkdir(parents=True, exist_ok=True)
    scan("Please write to Dana Whitfield at dana.whitfield@example.com.")  # warm-up, not timed
    counts = {}
    for name in args.sets.split(","):
        data = (args.inputs / f"{name}.jsonl").read_bytes()
        records = [json.loads(line) for line in data.decode("utf-8").splitlines()]
        if args.limit:
            records = records[: args.limit]
        lines = []
        unaligned = 0
        for record in records:
            begin = time.perf_counter()
            sanitized, values = scan(record["text"])
            ms = (time.perf_counter() - begin) * 1000
            spans, aligned = spans_of(record["text"], sanitized, values)
            if not aligned:
                unaligned += 1
            row = {"id": record["id"], "ms": round(ms, 3), "spans": spans}
            if not aligned:
                row["unaligned"] = True
            lines.append(json.dumps(row, sort_keys=True))
        (out / f"{name}.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")
        counts[name] = {"prompts": len(records), "unaligned": unaligned, "inputSha256": hashlib.sha256(data).hexdigest()}
        print(f"llmguard {name}: {len(records)} prompts, {unaligned} unaligned", flush=True)

    from llm_guard.input_scanners import anonymize as anonymize_module

    defaults = {
        key: repr(getattr(anonymize_module, key))
        for key in ("DEFAULT_ENTITY_TYPES",)
        if hasattr(anonymize_module, key)
    }
    meta = {
        "tool": "llmguard",
        "packages": {p: version(p) for p in ("llm-guard", "presidio-analyzer", "presidio-anonymizer", "transformers", "torch")},
        "settings": "Anonymize(Vault()) defaults; scan(prompt); vault emptied before each prompt",
        "defaults": defaults,
        "prompts": counts,
        "python": platform.python_version(),
        "machine": {"platform": platform.platform(), "processor": platform.processor()},
    }
    (out / "meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
