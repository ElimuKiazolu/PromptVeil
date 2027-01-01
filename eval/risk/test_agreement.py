"""Tests for agreement.py (python -m unittest test_agreement)."""

from __future__ import annotations

import math
import random
import unittest

from agreement import compare, confusion, exact, kappa


def pairs_from(table: list[list[int]]) -> list[tuple[str, str]]:
    levels = ["low", "medium", "high"]
    out = []
    for i, row in enumerate(table):
        for j, count in enumerate(row):
            out += [(levels[i], levels[j])] * count
    return out


class KappaTest(unittest.TestCase):
    def test_perfect_agreement_is_one(self) -> None:
        pairs = pairs_from([[5, 0, 0], [0, 3, 0], [0, 0, 2]])
        self.assertAlmostEqual(kappa(pairs, False), 1.0)
        self.assertAlmostEqual(kappa(pairs, True), 1.0)
        self.assertAlmostEqual(exact(pairs), 1.0)

    def test_unweighted_matches_hand_computation(self) -> None:
        # po = 0.76; pe = 0.5*0.5 + 0.3*0.3 + 0.2*0.2 = 0.38.
        table = [[40, 8, 2], [8, 20, 2], [2, 2, 16]]
        pairs = pairs_from(table)
        self.assertAlmostEqual(exact(pairs), 0.76)
        po, pe = 0.76, 0.38
        self.assertAlmostEqual(kappa(pairs, False), (po - pe) / (1 - pe))

    def test_weighted_counts_near_misses_as_half(self) -> None:
        # Observed and expected disagreement are both 0.5 * 0.5: kappa 0.
        self.assertAlmostEqual(kappa([("low", "low"), ("low", "medium")], True), 0.0)
        # Misses between neighbouring levels cost less when weighted.
        table = pairs_from([[3, 1, 0], [1, 3, 0], [0, 0, 4]])
        self.assertLess(kappa(table, False), kappa(table, True))
        self.assertTrue(math.isnan(kappa([], True)))

    def test_confusion_and_compare(self) -> None:
        first = {"a": "low", "b": "high", "c": "medium"}
        second = {"a": "low", "b": "medium", "c": "medium", "d": "high"}
        result = compare("x", first, second, random.Random(1))
        self.assertEqual(result["prompts"], 3)
        self.assertEqual(confusion([("high", "medium")])[2][1], 1)
        exact_metric = result["exact"]
        assert isinstance(exact_metric, dict)
        self.assertAlmostEqual(exact_metric["value"], 2 / 3)
        self.assertLessEqual(exact_metric["low"], exact_metric["value"])


if __name__ == "__main__":
    unittest.main()
