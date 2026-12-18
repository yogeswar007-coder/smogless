"""Numerical and coverage checks for the spatial PM2.5 model."""

import math
import unittest

from air.model import estimate_pm25, haversine_m, interpolate_background


ANCHOR = "2026-12-18T12:30:00Z"


def station(station_id, lon, lat, pm25, observed_at=ANCHOR):
    return {"station_id": station_id, "lon": lon, "lat": lat,
            "pm25_ug_m3": pm25, "observed_at_utc": observed_at}


class SpatialModelTests(unittest.TestCase):
    def test_haversine_units_and_coordinate_order(self):
        self.assertEqual(haversine_m(77.21, 28.61, 77.21, 28.61), 0)
        self.assertAlmostEqual(haversine_m(77.21, 28.61, 77.21, 29.61), 111194.93, places=2)
        self.assertLess(haversine_m(77.21, 28.61, 78.21, 28.61), 111194.93)

    def test_inverse_square_weighting(self):
        stations = [station("near", 77.21, 28.62, 100),
                    station("far", 77.21, 28.59, 200)]
        result = interpolate_background(77.21, 28.61, stations, ANCHOR)
        # The second monitor is exactly twice as far away. Its weight is 1/4.
        self.assertAlmostEqual(result["pm25_ug_m3"], 120.0)
        self.assertEqual(result["station_count"], 2)
        self.assertEqual(result["quality"], "limited")

    def test_identical_concentrations_and_adequate_coverage(self):
        stations = [station("north", 77.21, 28.62, 80),
                    station("southwest", 77.20, 28.60, 80),
                    station("southeast", 77.22, 28.60, 80)]
        result = interpolate_background(77.21, 28.61, stations, ANCHOR)
        self.assertAlmostEqual(result["pm25_ug_m3"], 80.0)
        self.assertEqual(result["quality"], "adequate")

    def test_exact_station_returns_measurement_including_zero(self):
        stations = [station("exact", 77.21, 28.61, 0),
                    station("north", 77.21, 28.62, 500)]
        result = interpolate_background(77.21, 28.61, stations, ANCHOR)
        self.assertEqual(result["pm25_ug_m3"], 0)
        self.assertEqual(result["nearest_station_m"], 0)
        self.assertEqual(result["station_count"], 1)

    def test_coincident_stations_prefer_complete_observation(self):
        stations = [dict(station("a", 77.21, 28.61, 20), coverage_pct=75),
                    dict(station("b", 77.21, 28.61, 40), coverage_pct=100)]
        result = interpolate_background(77.21, 28.61, stations, ANCHOR)
        self.assertEqual(result["pm25_ug_m3"], 40)
        self.assertEqual(result["station_count"], 1)

    def test_near_colocated_monitor_does_not_double_its_spatial_weight(self):
        preferred = dict(station("a", 77.21, 28.62, 100), coverage_pct=100)
        duplicate = dict(station("b", 77.210001, 28.62, 500), coverage_pct=75)
        other = station("c", 77.21, 28.59, 200)
        before = interpolate_background(77.21, 28.61, [preferred, other], ANCHOR)
        after = interpolate_background(77.21, 28.61, [duplicate, other, preferred], ANCHOR)
        self.assertEqual(before, after)
        self.assertAlmostEqual(after["pm25_ug_m3"], 120)

    def test_buffer_station_can_contribute_but_outside_query_is_unavailable(self):
        stations = [station("buffer", 77.21, 28.565, 100), station("pilot", 77.21, 28.585, 200)]
        snapshot = {"anchor_utc": ANCHOR, "fetched_at_utc": "2026-12-18T14:00:00Z", "stations": stations}
        result = estimate_pm25(77.21, 28.575, ANCHOR, "unknown", snapshot)
        self.assertAlmostEqual(result["pm25_ug_m3"], 150)
        self.assertEqual(result["station_count"], 2)
        self.assertIsNone(estimate_pm25(77.21, 28.565, ANCHOR, "unknown", snapshot)["pm25_ug_m3"])

    def test_invalid_and_misaligned_observations_are_excluded(self):
        stations = [station("valid", 77.21, 28.62, 100),
                    station("old", 77.21, 28.61, 500, "2026-12-18T11:30:00Z"),
                    station("negative", 77.22, 28.61, -1),
                    station("missing", 77.20, 28.61, None),
                    station("nan", 77.20, 28.62, math.nan),
                    station("bad-coordinate", 999, 28.61, 10),
                    station("valid", 77.21, 28.62, 100)]
        result = interpolate_background(77.21, 28.61, stations, ANCHOR)
        self.assertEqual(result["quality"], "unavailable")
        self.assertIsNone(result["pm25_ug_m3"])
        self.assertEqual(result["station_count"], 1)

    def test_radius_and_empty_inputs(self):
        distant = [station("far", 77.21, 28.70, 200)]
        result = interpolate_background(77.21, 28.61, distant, ANCHOR)
        self.assertEqual(result["quality"], "unavailable")
        self.assertGreater(result["nearest_station_m"], 5000)
        result = interpolate_background(77.21, 28.61, [], ANCHOR)
        self.assertIsNone(result["nearest_station_m"])
        self.assertIsNone(result["pm25_ug_m3"])

    def test_max_neighbors_and_extrapolation(self):
        stations = [station(str(i), 77.21, 28.61 + i * 0.005, 100 * i) for i in range(1, 7)]
        result = interpolate_background(77.21, 28.61, stations, ANCHOR)
        self.assertEqual(result["station_count"], 5)
        self.assertEqual(result["quality"], "limited")
        self.assertTrue(any("extrapolation" in note for note in result["notes"]))
        expected = sum((100 * i) / i**2 for i in range(1, 6)) / sum(1 / i**2 for i in range(1, 6))
        self.assertAlmostEqual(result["pm25_ug_m3"], expected)

    def test_near_station_does_not_create_infinite_weight(self):
        stations = [station("near", 77.21, 28.61000001, 12),
                    station("other", 77.21, 28.62, 400)]
        result = interpolate_background(77.21, 28.61, stations, ANCHOR)
        self.assertTrue(math.isfinite(result["pm25_ug_m3"]))
        self.assertGreaterEqual(result["pm25_ug_m3"], 12)
        self.assertLess(result["pm25_ug_m3"], 400)

    def test_public_estimator_respects_time_freshness_and_bounds(self):
        snapshot = {"anchor_utc": ANCHOR, "fetched_at_utc": "2026-12-18T14:00:00Z",
                    "stations": [station("a", 77.21, 28.61, 80)]}
        result = estimate_pm25(77.21, 28.61, ANCHOR, "major", snapshot)
        self.assertEqual(result["pm25_ug_m3"], 80)
        self.assertEqual(result, estimate_pm25(77.21, 28.61, ANCHOR, "path", snapshot))
        self.assertIsNone(estimate_pm25(77.21, 28.61, "2026-12-18T13:30:00Z", "road", snapshot)["pm25_ug_m3"])
        self.assertIsNone(estimate_pm25(78.21, 28.61, ANCHOR, "road", snapshot)["pm25_ug_m3"])
        snapshot["fetched_at_utc"] = "2026-12-18T16:00:00Z"
        result = estimate_pm25(77.21, 28.61, ANCHOR, "road", snapshot)
        self.assertEqual(result["quality"], "unavailable")
        self.assertTrue(any("freshness" in note for note in result["notes"]))
