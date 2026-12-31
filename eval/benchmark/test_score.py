"""Tests of the benchmark's matching and metrics (score.py) and of the
probe set's rules (probe.py).

    .venv/Scripts/python -X utf8 -m unittest -v test_score
"""
from __future__ import annotations

import math
import unittest

import numpy as np

import score

NAME = "Dana Whitfield"


def record(text: str, gold: list[dict], ignore: list[dict] | None = None) -> dict:
    return {"id": "t", "region": "GB", "category": "test", "text": text, "gold": gold, "ignore": ignore or []}


def span(start: int, end: int, cls: str) -> dict:
    return {"start": start, "end": end, "cls": cls}


class MatchingTests(unittest.TestCase):
    text = f"Write to {NAME} at dana.whitfield@example.com today."
    gold = [{"start": 9, "end": 23, "type": "PERSON"}, {"start": 27, "end": 52, "type": "EMAIL"}]

    def counts(self, spans, gold=None, ignore=None, with_public=False, classes=score.CLASSES):
        return score.prompt_counts(record(self.text, self.gold if gold is None else gold, ignore), spans, classes, with_public)

    def at(self, counts, name, cls):
        return int(counts[name][score.CLASSES.index(cls)])

    def test_exact_and_overlap(self):
        c = self.counts([span(9, 23, "PERSON"), span(27, 40, "EMAIL")])
        self.assertEqual(self.at(c, "exact_gold", "PERSON"), 1)
        self.assertEqual(self.at(c, "exact_gold", "EMAIL"), 0)
        self.assertEqual(self.at(c, "over_gold", "EMAIL"), 1)
        self.assertEqual(self.at(c, "over_pred", "EMAIL"), 1)

    def test_wrong_class_counts_for_neither(self):
        c = self.counts([span(9, 23, "ORG")])
        self.assertEqual(self.at(c, "over_gold", "PERSON"), 0)
        self.assertEqual(self.at(c, "pred", "ORG"), 1)
        self.assertEqual(self.at(c, "over_pred", "ORG"), 0)
        # It overlaps a gold value (of another class): not a false alarm.
        self.assertEqual(int(c["false_alarms"].sum()), 0)

    def test_false_alarm_over_no_gold(self):
        c = self.counts([span(0, 5, "PERSON")])
        self.assertEqual(int(c["false_alarms"].sum()), 1)

    def test_public_names_set_aside(self):
        gold = [{"start": 9, "end": 23, "type": "PERSON", "public": True}]
        aside = self.counts([span(9, 23, "PERSON")], gold=gold)
        self.assertEqual(int(aside["gold"].sum()), 0)
        self.assertEqual(int(aside["pred"].sum()), 0)
        counted = self.counts([], gold=gold, with_public=True)
        self.assertEqual(self.at(counted, "gold", "PERSON"), 1)

    def test_places_set_aside(self):
        c = self.counts([span(0, 5, "ADDRESS")], ignore=[{"start": 0, "end": 5}])
        self.assertEqual(int(c["pred"].sum()), 0)

    def test_classes_outside_the_set_left_out(self):
        c = self.counts([span(0, 5, "DOB")], classes=("PERSON", "ORG"))
        self.assertEqual(int(c["pred"].sum()), 0)

    def test_duplicates_collapse(self):
        c = self.counts([span(9, 23, "PERSON"), span(9, 23, "PERSON")])
        self.assertEqual(self.at(c, "pred", "PERSON"), 1)


class MetricTests(unittest.TestCase):
    def test_prf(self):
        p, r, f = score.prf(3, 4, 3, 6)
        self.assertAlmostEqual(float(p), 0.75)
        self.assertAlmostEqual(float(r), 0.5)
        self.assertAlmostEqual(float(f), 0.6)

    def test_no_prediction_and_no_gold(self):
        p, r, f = score.prf(0, 0, 0, 5)
        self.assertTrue(math.isnan(float(p)))
        self.assertEqual(float(r), 0.0)
        self.assertEqual(float(f), 0.0)
        _, r2, f2 = score.prf(0, 3, 0, 0)
        self.assertTrue(math.isnan(float(r2)) and math.isnan(float(f2)))

    def test_weights_resample_every_prompt_count(self):
        w = score.weights(50, "x")
        self.assertEqual(w.shape, (score.RESAMPLES, 50))
        self.assertTrue(np.all(w.sum(axis=1) == 50))
        self.assertTrue(np.array_equal(w, score.weights(50, "x")))


class MappingTests(unittest.TestCase):
    def test_types(self):
        self.assertEqual(score.map_type("presidio", "EMAIL_ADDRESS"), "EMAIL")
        self.assertEqual(score.map_type("llmguard", "CREDIT_CARD_RE"), "CARD")
        self.assertEqual(score.map_type("presidio", "UK_NHS"), "NATIONAL_ID")
        self.assertEqual(score.map_type("presidio", "URL"), None)
        self.assertEqual(score.map_type("promptveil", "POSTCODE"), "ADDRESS")


class ProbeTests(unittest.TestCase):
    def test_templates_are_new(self):
        import probe

        self.assertEqual(probe.check_templates()["shared"], 0)

    def test_probe_is_deterministic(self):
        import probe

        self.assertEqual(probe.generate(7), probe.generate(7))


if __name__ == "__main__":
    unittest.main()
