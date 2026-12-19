"""Unit tests for backend/routing/rank.py."""

from __future__ import annotations

import math
import unittest

from routing.rank import rank_candidates, summarize_comparison


class RoutingRankTests(unittest.TestCase):
    def test_fastest_and_lowest_dose_differ_on_fixture(self):
        # Explicitly synthetic fixture example where a slightly slower route has lower dose.
        routes = [
            {"route_id": "r-fast", "duration_s": 900.0},
            {"route_id": "r-calm", "duration_s": 1080.0},
        ]
        scores = [
            {"route_id": "r-fast", "dose_ug": 80.0, "quality": "adequate"},
            {"route_id": "r-calm", "dose_ug": 60.0, "quality": "adequate"},
        ]
        self.assertEqual(
            rank_candidates(routes, scores),
            {"fastest_route_id": "r-fast", "lowest_dose_route_id": "r-calm"},
        )
        summary = summarize_comparison(routes, scores, similar_threshold_pct=2.0)
        self.assertEqual(summary["detour_s"], 180.0)
        self.assertEqual(summary["reduction_pct"], 25.0)
        self.assertFalse(summary["incomplete"])
        self.assertFalse(summary["similar"])

    def test_deterministic_tie_breaks(self):
        routes = [
            {"route_id": "r-b", "duration_s": 600.0},
            {"route_id": "r-a", "duration_s": 600.0},
            {"route_id": "r-c", "duration_s": 700.0},
        ]
        # Equal dose between r-c (slower) and r-b (faster) -> faster wins, then route_id.
        scores = [
            {"route_id": "r-a", "dose_ug": 50.0, "quality": "adequate"},
            {"route_id": "r-b", "dose_ug": 40.0, "quality": "adequate"},
            {"route_id": "r-c", "dose_ug": 40.0, "quality": "adequate"},
        ]
        self.assertEqual(
            rank_candidates(routes, scores),
            {"fastest_route_id": "r-a", "lowest_dose_route_id": "r-b"},
        )
        # Same duration and same dose -> lexicographically smallest route_id.
        scores_tie = [
            {"route_id": "r-b", "dose_ug": 40.0, "quality": "adequate"},
            {"route_id": "r-a", "dose_ug": 40.0, "quality": "adequate"},
        ]
        self.assertEqual(
            rank_candidates(routes, scores_tie),
            {"fastest_route_id": "r-a", "lowest_dose_route_id": "r-a"},
        )

    def test_zero_baseline_and_similarity_flag(self):
        routes = [
            {"route_id": "r1", "duration_s": 300.0},
            {"route_id": "r2", "duration_s": 360.0},
        ]
        zero_scores = [
            {"route_id": "r1", "dose_ug": 0.0, "quality": "adequate"},
            {"route_id": "r2", "dose_ug": 1.0, "quality": "adequate"},
        ]
        summary = summarize_comparison(routes, zero_scores)
        self.assertEqual(summary["fastest_route_id"], "r1")
        self.assertEqual(summary["lowest_dose_route_id"], "r1")
        self.assertEqual(summary["detour_s"], 0.0)
        self.assertIsNone(summary["reduction_pct"])

        close_scores = [
            {"route_id": "r1", "dose_ug": 100.0, "quality": "adequate"},
            {"route_id": "r2", "dose_ug": 99.0, "quality": "adequate"},
        ]
        close = summarize_comparison(routes, close_scores, similar_threshold_pct=2.0)
        self.assertEqual(close["reduction_pct"], 1.0)
        self.assertTrue(close["similar"])

    def test_missing_unavailable_single_and_all_missing_scores(self):
        routes = [
            {"route_id": "r1", "duration_s": 500.0},
            {"route_id": "r2", "duration_s": 600.0},
        ]
        # Fastest missing dose -> r2 is lowest valid dose, no reduction_pct or detour_s.
        partial = [
            {"route_id": "r1", "dose_ug": None, "quality": "unavailable"},
            {"route_id": "r2", "dose_ug": 45.0, "quality": "limited"},
        ]
        summary = summarize_comparison(routes, partial)
        self.assertEqual(summary["fastest_route_id"], "r1")
        self.assertEqual(summary["lowest_dose_route_id"], "r2")
        self.assertIsNone(summary["detour_s"])
        self.assertIsNone(summary["reduction_pct"])
        self.assertTrue(summary["incomplete"])

        # Missing entry entirely is treated as unavailable, never zero.
        self.assertEqual(
            rank_candidates(routes, [{"route_id": "r2", "dose_ug": 45.0, "quality": "adequate"}]),
            {"fastest_route_id": "r1", "lowest_dose_route_id": "r2"},
        )

        # All unavailable -> lowest_dose_route_id is None.
        unavailable = [{"route_id": "r1", "dose_ug": None, "quality": "unavailable"}]
        self.assertEqual(
            rank_candidates(routes, unavailable),
            {"fastest_route_id": "r1", "lowest_dose_route_id": None},
        )

        # Single-route case.
        single = summarize_comparison([routes[0]], [{"route_id": "r1", "dose_ug": 20.0, "quality": "adequate"}])
        self.assertEqual(single["fastest_route_id"], "r1")
        self.assertEqual(single["lowest_dose_route_id"], "r1")
        self.assertIsNone(single["reduction_pct"])
        self.assertIsNone(single["detour_s"])
        self.assertFalse(single["incomplete"])

    def test_rejects_invalid_inputs(self):
        with self.assertRaises(ValueError):
            rank_candidates([], [])
        with self.assertRaises(ValueError):
            rank_candidates([{"route_id": "r1", "duration_s": 10}, {"route_id": "r1", "duration_s": 20}], [])
        with self.assertRaises(ValueError):
            rank_candidates([{"route_id": "r1", "duration_s": 10}], [{"route_id": "r1", "dose_ug": -1.0}])
        with self.assertRaises(ValueError):
            rank_candidates([{"route_id": "r1", "duration_s": 10}], [{"route_id": "r1", "dose_ug": math.nan}])
        with self.assertRaises(ValueError):
            rank_candidates([{"route_id": "r1", "duration_s": 10}], [{"route_id": "r1", "dose_ug": True}])
        with self.assertRaises(ValueError):
            rank_candidates(
                [{"route_id": "r1", "duration_s": 10}],
                [{"route_id": "r1", "dose_ug": 1.0}, {"route_id": "r1", "dose_ug": 2.0}],
            )
