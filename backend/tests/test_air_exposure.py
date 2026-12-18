"""Tests of route dose units, arrival times, aggregation and coverage."""

from copy import deepcopy
from datetime import datetime, timedelta, timezone
import unittest
from unittest.mock import patch

from air.exposure import score_route
from api import adapters
from air.providers import iso


ANCHOR = "2026-12-18T00:00:00Z"


def segment(seconds, midpoint=(77.21, 28.61), road_class="street", length=100):
    return {"midpoint": list(midpoint), "length_m": length, "duration_s": seconds, "road_class": road_class}


def route(*segments):
    return {"route_id": "test-route", "distance_m": sum(s["length_m"] for s in segments),
            "duration_s": sum(s["duration_s"] for s in segments), "segments": list(segments)}


def estimate(concentration, distance=1200.0, quality="adequate", notes=None):
    return {"pm25_ug_m3": concentration, "nearest_station_m": distance, "station_count": 3,
            "quality": quality, "notes": notes or []}


class ExposureTests(unittest.TestCase):
    def setUp(self):
        stations = [dict(station_id=str(i), lon=lon, lat=lat, pm25_ug_m3=100, observed_at_utc=ANCHOR)
                    for i, (lon, lat) in enumerate([(77.21, 28.62), (77.20, 28.60), (77.22, 28.60)])]
        hour = datetime(2026, 12, 18, tzinfo=timezone.utc)
        self.snapshot = {"data_mode": "synthetic", "anchor_utc": ANCHOR,
                         "fetched_at_utc": "2026-12-18T00:05:00Z", "stations": stations,
                         "hourly_curve": [{"time_utc": iso(hour + timedelta(hours=i)), "pm25_ug_m3": 100}
                                          for i in range(4)]}

    def test_hand_calculated_dose_for_each_mode(self):
        for mode, expected in (("walk", 2), ("run", 5), ("cycle", 4)):
            with self.subTest(mode=mode):
                result = score_route(route(segment(60)), ANCHOR, mode, self.snapshot)
                self.assertAlmostEqual(result["dose_ug"], expected)
                self.assertAlmostEqual(result["mean_pm25_ug_m3"], 100)
                self.assertEqual(result["quality"], "adequate")

    def test_uses_snapshot_breathing_rate_assumption(self):
        self.snapshot["assumptions"] = {"run": {"breathing_rate_l_min": 30, "road_factors_version": "none"}}
        result = score_route(route(segment(60)), ANCHOR, "run", self.snapshot)
        self.assertAlmostEqual(result["dose_ug"], 3)
        self.assertTrue(any("30 L/min" in note for note in result["notes"]))

    def test_time_weighting_and_midpoint_times_across_hour(self):
        first = segment(60, (77.21, 28.61), "street")
        second = segment(120, (77.22, 28.62), "path")
        with patch("air.exposure.estimate_pm25", side_effect=[
                estimate(100, 1000, notes=["Hourly model"]),
                estimate(50, 2000, "limited", ["Hourly model", "Sparse station coverage"])]) as model:
            result = score_route(route(first, second), "2026-12-18T00:59:30Z", "run", self.snapshot)
        self.assertAlmostEqual(result["dose_ug"], 10)
        self.assertAlmostEqual(result["mean_pm25_ug_m3"], 200 / 3)
        self.assertEqual(result["nearest_station_m"], 1000)
        self.assertEqual(result["max_nearest_station_m"], 2000)
        self.assertEqual(result["quality"], "limited")
        self.assertEqual(result["notes"].count("Hourly model"), 1)
        self.assertEqual([call.args[:4] for call in model.call_args_list],
                         [(77.21, 28.61, "2026-12-18T01:00:00Z", "street"),
                          (77.22, 28.62, "2026-12-18T01:01:30Z", "path")])

    def test_cleaner_mean_concentration_can_still_give_higher_dose(self):
        with patch("air.exposure.estimate_pm25", side_effect=[estimate(100), estimate(70), estimate(40)]):
            short = score_route(route(segment(60)), ANCHOR, "walk", self.snapshot)
            long = score_route(route(segment(120)), ANCHOR, "walk", self.snapshot)
            cleaner_detour = score_route(route(segment(90)), ANCHOR, "walk", self.snapshot)
        self.assertLess(long["mean_pm25_ug_m3"], short["mean_pm25_ug_m3"])
        self.assertAlmostEqual(short["dose_ug"], 2)
        self.assertAlmostEqual(long["dose_ug"], 2.8)
        self.assertAlmostEqual(cleaner_detour["dose_ug"], 1.2)

    def test_zero_concentration_is_valid_zero_dose(self):
        for s in self.snapshot["stations"]:
            s["pm25_ug_m3"] = 0
        result = score_route(route(segment(60)), ANCHOR, "run", self.snapshot)
        self.assertEqual(result["dose_ug"], 0)
        self.assertEqual(result["mean_pm25_ug_m3"], 0)
        self.assertEqual(result["quality"], "adequate")

    def test_missing_segment_invalidates_whole_route(self):
        with patch("air.exposure.estimate_pm25", side_effect=[
                estimate(80, 1000), estimate(None, 5000, "unavailable", ["No nearby monitor"])]) as model:
            result = score_route(route(segment(60), segment(60)), ANCHOR, "walk", self.snapshot)
        self.assertEqual(model.call_count, 2)
        self.assertIsNone(result["dose_ug"])
        self.assertIsNone(result["mean_pm25_ug_m3"])
        self.assertEqual(result["quality"], "unavailable")
        self.assertEqual(result["nearest_station_m"], 1000)
        self.assertEqual(result["max_nearest_station_m"], 5000)
        self.assertTrue(any("1 of 2 segments" in note for note in result["notes"]))

    def test_missing_station_distance_does_not_invent_route_coverage(self):
        with patch("air.exposure.estimate_pm25", side_effect=[
                estimate(80, 1000), estimate(None, None, "unavailable")]):
            result = score_route(route(segment(60), segment(60)), ANCHOR, "walk", self.snapshot)
        self.assertIsNone(result["nearest_station_m"])
        self.assertIsNone(result["max_nearest_station_m"])

    def test_rejects_invalid_route_totals_and_segments(self):
        invalid_routes = [route(), route(segment(0)), route(segment(60, (999, 28.61))),
                          route(segment(60, road_class="invalid")),
                          dict(route(segment(60)), duration_s=90),
                          dict(route(segment(60)), distance_m=300)]
        with patch("air.exposure.estimate_pm25") as model:
            for candidate in invalid_routes:
                with self.subTest(candidate=candidate):
                    self.assertIsNone(score_route(candidate, ANCHOR, "run", self.snapshot)["dose_ug"])
            model.assert_not_called()

    def test_accepts_consistent_rounded_route_totals(self):
        candidate = dict(route(segment(60)), duration_s=60.4, distance_m=100.4)
        result = score_route(candidate, ANCHOR, "walk", self.snapshot)
        self.assertAlmostEqual(result["dose_ug"], 2)

    def test_full_journey_must_be_within_supported_time_window(self):
        # The midpoint is inside the final forecast hour, but arrival is outside it.
        result = score_route(route(segment(120)), "2026-12-18T02:59:00Z", "run", self.snapshot)
        self.assertIsNone(result["dose_ug"])
        before_anchor = score_route(route(segment(120)), "2026-12-17T23:59:30Z", "run", self.snapshot)
        self.assertIsNone(before_anchor["dose_ug"])
        self.snapshot["hourly_curve"].pop(1)
        gap = score_route(route(segment(9000)), ANCHOR, "run", self.snapshot)
        self.assertIsNone(gap["dose_ug"])

    def test_recorded_replay_without_forecast_curve(self):
        later = "2026-12-18T01:00:00Z"
        recorded = {**self.snapshot, "data_mode": "recorded", "fetched_at_utc": "2026-12-19T10:00:00Z",
                    "station_series": self.snapshot["stations"] + [
                        dict(s, observed_at_utc=later, pm25_ug_m3=160) for s in self.snapshot["stations"]]}
        del recorded["hourly_curve"]
        result = score_route(route(segment(3600)), ANCHOR, "run", recorded)
        self.assertAlmostEqual(result["mean_pm25_ug_m3"], 130)
        self.assertAlmostEqual(result["dose_ug"], 390)
        self.assertEqual(result["quality"], "adequate")

    def test_invalid_mode_or_rate_or_road_factors(self):
        candidate = route(segment(60))
        self.assertIsNone(score_route(candidate, ANCHOR, "drive", self.snapshot)["dose_ug"])
        self.snapshot["assumptions"] = {"run": {"breathing_rate_l_min": -1}}
        self.assertIsNone(score_route(candidate, ANCHOR, "run", self.snapshot)["dose_ug"])
        self.snapshot["assumptions"] = {"run": {"breathing_rate_l_min": 50, "road_factors_version": "heuristic-v1"}}
        self.assertIsNone(score_route(candidate, ANCHOR, "run", self.snapshot)["dose_ug"])

    def test_normal_backend_adapter_is_deterministic(self):
        candidate = route(segment(60), segment(90, (77.22, 28.61)))
        before = deepcopy((candidate, self.snapshot))
        result = adapters.score(candidate, ANCHOR, "run", self.snapshot)
        self.assertEqual(result, adapters.score(candidate, ANCHOR, "run", self.snapshot))
        self.assertEqual((candidate, self.snapshot), before)
        self.assertAlmostEqual(result["dose_ug"], 12.5)
