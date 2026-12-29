"""Tests for the dataset generator: .venv/Scripts/python -m unittest -v"""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import generate
from promptgen import split as splits
from promptgen.render import tokenize
from promptgen.templates import skeleton
from promptgen.templates_eval import TEMPLATES as EVAL
from promptgen.templates_native import NATIVE
from promptgen.templates_train import TEMPLATES as TRAIN
from promptgen.templates_validation import TEMPLATES as VALIDATION


def build(out: Path, seed: int = 7) -> dict[str, str]:
    generate.main(["--seed", str(seed), "--eval-per-region", "12", "--validation-per-region", "12", "--train-per-region", "12", "--out", str(out), "--no-card"])
    return json.loads((out / "manifest.json").read_text(encoding="utf-8"))["files"]


class Tokens(unittest.TestCase):
    def test_words_marks_and_punctuation(self) -> None:
        tokens = [t for t, _, _ in tokenize("Hi O'Neil, call +44 7400 123456!", 0)]
        self.assertEqual(tokens, ["Hi", "O'Neil", ",", "call", "+", "44", "7400", "123456", "!"])

    def test_combining_marks_stay_in_the_word(self) -> None:
        self.assertEqual([t for t, _, _ in tokenize("จันอ้น ok", 0)], ["จันอ้น", "ok"])

    def test_offsets(self) -> None:
        for token, a, b in tokenize("  Priya Venkataraman.", 10):
            self.assertEqual("x" * 10 + "  Priya Venkataraman."[a - 10 : b - 10], "x" * 10 + token)


class Splits(unittest.TestCase):
    def test_every_word_has_one_split(self) -> None:
        self.assertIn(splits.bucket("Venkataraman"), splits.SPLITS)
        self.assertEqual(splits.bucket("Hope"), splits.bucket("HOPE"))

    def test_structural_words_do_not_decide(self) -> None:
        name = next(w for w in ("Hale", "Park", "Ross", "Lee", "Kim") if splits.bucket(w) == "eval")
        self.assertTrue(splits.fits(f"{name} Logistics Ltd", "eval"))
        self.assertFalse(splits.fits(f"{name} Logistics Ltd", "train"))

    def test_templates_are_disjoint(self) -> None:
        sets = [{skeleton(t.text) for t in group} for group in (EVAL, VALIDATION, TRAIN)]
        self.assertFalse(sets[0] & sets[1] or sets[0] & sets[2] or sets[1] & sets[2])
        self.assertEqual(len({t.id for t in EVAL + VALIDATION + TRAIN}), len(EVAL) + len(VALIDATION) + len(TRAIN))

    def test_the_evaluation_share_is_one_word_in_four(self) -> None:
        # The validation share came out of training's: evaluation kept its words.
        words = [f"w{i}x" for i in range(4000)]
        shares = {split: sum(splits.bucket(w) == split for w in words) / len(words) for split in splits.SPLITS}
        self.assertAlmostEqual(shares["eval"], 0.25, delta=0.03)
        self.assertAlmostEqual(shares["validation"], 0.125, delta=0.03)

    def test_validation_never_takes_evaluation_words(self) -> None:
        name = next(w for w in ("Hale", "Park", "Ross", "Lee", "Kim", "Shaw", "Moss") if splits.bucket(w) == "eval")
        self.assertFalse(splits.fits_any(name, ("validation", "train")))


class Dataset(unittest.TestCase):
    def test_same_seed_same_bytes_other_seed_other_bytes(self) -> None:
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b, tempfile.TemporaryDirectory() as c:
            self.assertEqual(build(Path(a)), build(Path(b)))
            self.assertNotEqual(build(Path(a)), build(Path(c), seed=8))

    def test_records_are_balanced_and_labelled(self) -> None:
        with tempfile.TemporaryDirectory() as out:
            build(Path(out))
            for split in splits.SPLITS:
                rows = [json.loads(line) for line in (Path(out) / f"{split}.jsonl").read_text(encoding="utf-8").splitlines()]
                # Native-script prompts come on top of the region cycle (see Native).
                rows = [row for row in rows if "native" not in row["hard"]]
                regions = {row["region"] for row in rows}
                self.assertEqual(len(regions), 14)
                self.assertEqual(len(rows), 14 * 12)
                for row in rows:
                    self.assertEqual(row["split"], split)
                    for span in row["spans"]:
                        first = next(k for k, (s, _) in enumerate(row["offsets"]) if s == span["start"])
                        self.assertEqual(row["tags"][first], "B-" + span["label"])
                    for place in row["places"]:
                        # An unlabelled city: on token boundaries, inside no span, tagged O.
                        inside = [k for k, (s, e) in enumerate(row["offsets"]) if s >= place["start"] and e <= place["end"]]
                        self.assertTrue(inside)
                        self.assertTrue(all(row["tags"][k] == "O" for k in inside))

    def test_the_check_refuses_shared_names(self) -> None:
        row = {
            "id": "x",
            "text": "Kai Hale",
            "tokens": ["Kai", "Hale"],
            "offsets": [[0, 3], [4, 8]],
            "tags": ["B-PERSON", "I-PERSON"],
            "spans": [{"start": 0, "end": 8, "label": "PERSON"}],
        }
        with self.assertRaises(generate.CheckError):
            generate.check({"eval": [row], "train": [dict(row, id="y")]})


class Native(unittest.TestCase):
    def test_native_templates_are_disjoint_from_every_other_set(self) -> None:
        groups = {split: [t.text for t in templates] for split, templates in generate.ALL_TEMPLATES.items()}
        skeletons = {split: {skeleton(text) for text in texts} for split, texts in groups.items()}
        for a, b in generate.PAIRS:
            self.assertFalse(skeletons[a] & skeletons[b], (a, b))
        ids = [t.id for templates in generate.ALL_TEMPLATES.values() for t in templates]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertFalse(any(sets.get("eval") for sets in NATIVE.values()))

    def test_probe_set_counts_and_names(self) -> None:
        with tempfile.TemporaryDirectory() as out:
            build(Path(out))
            rows = [json.loads(line) for line in (Path(out) / "probe-native.jsonl").read_text(encoding="utf-8").splitlines()]
            train = [json.loads(line) for line in (Path(out) / "train.jsonl").read_text(encoding="utf-8").splitlines()]
            eval_rows = (Path(out) / "eval.jsonl").read_text(encoding="utf-8")
            for locale in NATIVE:
                mine = [row for row in rows if row["locale"] == locale]
                self.assertEqual(sum("native-no-name" in row["hard"] for row in mine), 42)
                self.assertEqual(sum("native-no-name" not in row["hard"] for row in mine), 40)
            self.assertTrue(all(row["split"] == "probe" for row in rows))
            # Names come from the evaluation share: never a training word.
            train_words = {splits.fold(w) for row in train for span in row["spans"] if span["label"] in ("PERSON", "ORG") for w in splits.name_words(row["text"][span["start"] : span["end"]])}
            for row in rows:
                for span in row["spans"]:
                    for word in splits.name_words(row["text"][span["start"] : span["end"]]):
                        self.assertNotIn(splits.fold(word), train_words)
                        # A Han name joins family and given name (each drawn
                        # from the evaluation share) into one word.
                        if row["script"] != "Han":
                            self.assertEqual(splits.bucket(word), "eval")
            # The probe set is not in the evaluation split.
            self.assertFalse(any(row["text"] in eval_rows for row in rows if not row["spans"]))

    def test_native_names_stand_apart_from_the_text(self) -> None:
        # Outside Han (one word per character) a name must not be joined to
        # the letters around it: the tokenizer would read one word.
        with tempfile.TemporaryDirectory() as out:
            build(Path(out))
            for name in ("train.jsonl", "validation.jsonl", "probe-native.jsonl"):
                for line in (Path(out) / name).read_text(encoding="utf-8").splitlines():
                    row = json.loads(line)
                    if "native" not in row["hard"] or row["script"] == "Han":
                        continue
                    text = row["text"]
                    for span in row["spans"]:
                        before = text[span["start"] - 1] if span["start"] > 0 else " "
                        after = text[span["end"]] if span["end"] < len(text) else " "
                        self.assertFalse(before.isalpha(), (row["id"], text))
                        self.assertFalse(after.isalpha(), (row["id"], text))


class Processes(unittest.TestCase):
    def test_same_bytes_in_another_process(self) -> None:
        """String hashing differs per process; the output must not."""
        files = []
        with tempfile.TemporaryDirectory() as root:
            for hash_seed in ("1", "2"):
                out = Path(root) / hash_seed
                args = [sys.executable, "generate.py", "--eval-per-region", "20", "--train-per-region", "20", "--out", str(out), "--no-card"]
                env = dict(os.environ, PYTHONHASHSEED=hash_seed, PYTHONUTF8="1")
                subprocess.run(args, check=True, cwd=Path(__file__).parent, env=env, capture_output=True)
                files.append(json.loads((out / "manifest.json").read_text(encoding="utf-8"))["files"])
        self.assertEqual(files[0], files[1])


class Bytes(unittest.TestCase):
    def test_manifest_hash_is_the_file_hash(self) -> None:
        with tempfile.TemporaryDirectory() as out:
            files = build(Path(out))
            data = (Path(out) / "eval.jsonl").read_bytes()
            self.assertEqual(files["eval.jsonl"], hashlib.sha256(data).hexdigest())


if __name__ == "__main__":
    unittest.main()
