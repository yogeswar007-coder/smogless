"""Regression tests for benchmark denominators and replay provenance."""

import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from routing import benchmark
from routing.replay_bundle import build_bundle


class RoutingBenchmarkTests(unittest.TestCase):
    def test_fixed_pairs_and_unavailable_comparisons(self):
        self.assertEqual(len(set(benchmark.PAIRS)), 10)
        routes = [{"route_id": "fast", "duration_s": 100}, {"route_id": "slow", "duration_s": 120}]

        def score(route, departure, mode, snapshot):
            return {"dose_ug": None if route["route_id"] == "fast" else 12,
                    "quality": "unavailable" if route["route_id"] == "fast" else "limited"}

        with patch.object(benchmark, "validate_route"), patch.object(benchmark, "score_route", side_effect=score):
            options = benchmark.evaluate_routes(routes, {}, "2026-12-17", "run")
        summary = benchmark.summarize([{"status": "scored", "routes": routes, "options": options},
                                       {"status": "no_routes", "options": []}])
        self.assertEqual(options[0]["departure_utc"], "2026-12-17T00:30:00Z")
        self.assertEqual(options[-1]["departure_utc"], "2026-12-17T04:00:00Z")
        self.assertEqual(summary["incomplete_departures"], 8)
        self.assertEqual(summary["comparable_departures"], 0)
        self.assertIsNone(summary["mean_reduction_pct"])
        self.assertEqual(summary["case_statuses"], {"scored": 1, "no_routes": 1})

    def test_quota_is_a_failed_case(self):
        with patch.object(benchmark, "get_candidate_routes", side_effect=HTTPError("", 429, "", {}, None)):
            case = benchmark.run_case(benchmark.PAIRS[0], {}, "2026-12-17", "run")
        self.assertEqual(case["http_status"], 429)
        self.assertEqual(case["options"], [])

    def test_replay_keeps_independent_retrieval_date(self):
        snapshot = {"snapshot_id": "test", "data_mode": "recorded", "model_version": "idw-v2",
                    "station_series": [{}], "sources": ["Test input"],
                    "provenance": {"forecast_issued_at_utc": None}}
        pair = list(benchmark.PAIRS[0])
        report = {"snapshot_id": "test", "model_version": "idw-v2", "date_local": "2026-12-17",
                  "run_speed_km_h": 8, "cases": [{"pair": pair, "status": "scored", "query": {},
                                                  "routes": [{}], "route_provenance": {
                                                      "provider": "Test provider", "attribution": "Test",
                                                      "retrieved_date_utc": "2026-12-18"}}]}
        bundle = build_bundle(snapshot, report, pair, "test")
        self.assertEqual(bundle["manifest"]["route_retrieval"]["retrieved_date_utc"], "2026-12-18")
        self.assertIsNone(bundle["manifest"]["forecast_issued_at_utc"])
        with self.assertRaises(ValueError):
            build_bundle(dict(snapshot, snapshot_id="different"), report, pair, "test")
