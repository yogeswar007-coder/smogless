"""Prepare measured-replay snapshots without inventing observation or forecast times."""

import unittest

from air.exposure import score_route
from air.replay import build_recorded_snapshot


START = "2026-12-17T00:30:00Z"
END = "2026-12-17T02:30:00Z"
FETCHED = "2026-12-18T16:00:00Z"
TIMES = [START, "2026-12-17T01:30:00Z", END]


def observations(station_id, lon, lat, values, coverage=100):
    return [{"station_id": station_id, "name": station_id, "lon": lon, "lat": lat,
             "sensor_id": int(station_id), "observed_at_utc": stamp, "pm25_ug_m3": value,
             "coverage_pct": coverage} for stamp, value in zip(TIMES, values)]


class RecordedSnapshotTests(unittest.TestCase):
    def setUp(self):
        # Synthetic test inputs exercise the structure of a measured-only replay.
        self.dataset = {"data_mode": "recorded", "sources": ["Test observations"], "observations": (
            observations("1", 77.21, 28.58, [100, 110, 120]) +
            observations("2", 77.22, 28.59, [80, 90, 100]) +
            observations("3", 77.20, 28.565, [120, 130, 140]) +
            observations("4", 77.200001, 28.565, [999, 999, 999], coverage=75) +
            observations("5", 77.21, 28.59, [999, 999]))}

    def test_replay_uses_complete_unique_cohort_and_actual_retrieval_time(self):
        snapshot = build_recorded_snapshot(self.dataset, START, END, FETCHED)
        self.assertEqual(snapshot["data_mode"], "recorded")
        self.assertEqual(snapshot["fetched_at_utc"], FETCHED)
        self.assertEqual(snapshot["anchor_utc"], START)
        self.assertEqual([row["station_id"] for row in snapshot["stations"]], ["1", "2", "3"])
        self.assertEqual(len(snapshot["station_series"]), 9)
        self.assertEqual([row["pm25_ug_m3"] for row in snapshot["hourly_curve"]], [100, 110, 120])
        self.assertEqual(snapshot["provenance"]["hourly_curve_kind"], "recorded_monitor_mean")
        self.assertIsNone(snapshot["provenance"]["forecast_issued_at_utc"])

    def test_air_snapshot_scores_route_without_forecast(self):
        snapshot = build_recorded_snapshot(self.dataset, START, END, FETCHED)
        route = {"route_id": "sample", "distance_m": 100, "duration_s": 60,
                 "segments": [{"midpoint": [77.21, 28.58], "duration_s": 60,
                               "length_m": 100, "road_class": "street"}]}
        result = score_route(route, START, "walk", snapshot)
        self.assertAlmostEqual(result["dose_ug"], (100 + 10 / 120) * 20 / 1000)
        self.assertIsNotNone(result["mean_pm25_ug_m3"])

    def test_replay_rejects_missing_hours_or_insufficient_sites(self):
        missing = dict(self.dataset, observations=[row for row in self.dataset["observations"]
                                                  if row["observed_at_utc"] != TIMES[1]])
        with self.assertRaisesRegex(ValueError, "missing an hour"):
            build_recorded_snapshot(missing, START, END, FETCHED)
        sparse = dict(self.dataset, observations=observations("1", 77.21, 28.58, [100, 110, 120]))
        with self.assertRaisesRegex(ValueError, "Insufficient"):
            build_recorded_snapshot(sparse, START, END, FETCHED)

    def test_replay_rejects_wrong_source_or_fabricated_early_retrieval(self):
        with self.assertRaises(ValueError):
            build_recorded_snapshot(dict(self.dataset, data_mode="synthetic"), START, END, FETCHED)
        with self.assertRaises(ValueError):
            build_recorded_snapshot(self.dataset, START, END, START)
