"""Tests for the time-dependent station and regional forecast models."""

from datetime import datetime, timezone
import unittest

from air.model import estimate_pm25
from air.temporal import hourly_value, recorded_hours, regional_ratio


ANCHOR = "2026-12-18T12:30:00Z"
LATER = "2026-12-18T13:30:00Z"
LON, LAT = 77.21, 28.61


def timestamp(hour, minute=0):
    return datetime(2026, 12, 18, hour, minute, tzinfo=timezone.utc)


def row(hour, value, minute=0):
    return {"time_utc": timestamp(hour, minute).isoformat(), "pm25_ug_m3": value}


def station(station_id, lon, lat, value, stamp=ANCHOR):
    return {"station_id": station_id, "lon": lon, "lat": lat,
            "pm25_ug_m3": value, "observed_at_utc": stamp}


class TemporalModelTests(unittest.TestCase):
    def setUp(self):
        self.curve = [row(12, 80), row(13, 120), row(14, 180)]
        self.stations = [station("a", 77.21, 28.62, 100),
                         station("b", 77.20, 28.60, 100),
                         station("c", 77.22, 28.60, 100)]
        self.live = {"data_mode": "live", "anchor_utc": ANCHOR,
                     "fetched_at_utc": "2026-12-18T14:00:00Z",
                     "stations": self.stations, "hourly_curve": self.curve}

    def test_hourly_lookup_at_endpoints_and_inside_hour(self):
        self.assertEqual(hourly_value(self.curve, timestamp(12)), 80)
        self.assertEqual(hourly_value(self.curve, timestamp(14)), 180)
        self.assertEqual(hourly_value(self.curve, timestamp(12, 30)), 100)
        self.assertEqual(hourly_value(self.curve, timestamp(13, 15)), 135)

    def test_interpolation_across_utc_midnight(self):
        curve = [{"time_utc": "2026-12-18T23:00:00Z", "pm25_ug_m3": 80},
                 {"time_utc": "2026-12-19T00:00:00Z", "pm25_ug_m3": 100}]
        self.assertEqual(hourly_value(curve, timestamp(23, 30)), 90)

    def test_hourly_lookup_rejects_extrapolation_and_missing_hour(self):
        self.assertIsNone(hourly_value(self.curve, timestamp(11, 59)))
        self.assertIsNone(hourly_value(self.curve, timestamp(14, 1)))
        self.assertIsNone(hourly_value([self.curve[0], self.curve[2]], timestamp(13)))
        self.assertIsNone(hourly_value([self.curve[0], row(13, None), self.curve[2]], timestamp(13, 30)))
        self.assertIsNone(hourly_value([self.curve[0], row(13, -1), self.curve[2]], timestamp(12, 30)))
        self.assertIsNone(hourly_value([self.curve[0], row(12, 90)], timestamp(12)))

    def test_forecast_ratio_uses_interpolated_anchor(self):
        self.assertAlmostEqual(regional_ratio(self.curve, timestamp(12, 30), timestamp(13, 30)), 1.5)
        self.assertIsNone(regional_ratio(self.curve, timestamp(13), timestamp(12)))
        self.assertIsNone(regional_ratio([row(12, 0), row(13, 20)], timestamp(12), timestamp(13)))
        self.assertEqual(regional_ratio([row(12, 20), row(13, 0)], timestamp(12), timestamp(13)), 0)

    def test_live_estimates_scale_and_keep_spatial_coverage(self):
        base = estimate_pm25(LON, LAT, ANCHOR, "path", self.live)
        future = estimate_pm25(LON, LAT, LATER, "major", self.live)
        self.assertAlmostEqual(base["pm25_ug_m3"], 100)
        self.assertAlmostEqual(future["pm25_ug_m3"], 150)
        self.assertEqual(future["quality"], base["quality"])
        self.assertEqual(future["nearest_station_m"], base["nearest_station_m"])
        self.assertEqual(future["station_count"], base["station_count"])
        self.assertTrue(any("forecast ratio" in note for note in future["notes"]))

    def test_live_reference_valid_but_future_unavailable_if_curve_invalid(self):
        self.live["hourly_curve"] = [row(12, 0), row(13, 0), row(14, 100)]
        self.assertAlmostEqual(estimate_pm25(LON, LAT, ANCHOR, "road", self.live)["pm25_ug_m3"], 100)
        future = estimate_pm25(LON, LAT, LATER, "road", self.live)
        self.assertIsNone(future["pm25_ug_m3"])
        self.assertEqual(future["quality"], "unavailable")
        self.assertEqual(future["station_count"], 3)
        self.live["hourly_curve"] = self.curve
        self.assertIsNone(estimate_pm25(LON, LAT, "2026-12-18T12:00:00Z", "road", self.live)["pm25_ug_m3"])
        self.assertIsNone(estimate_pm25(LON, LAT, "2026-12-18T14:01:00Z", "road", self.live)["pm25_ug_m3"])

    def test_zero_future_value_is_preserved(self):
        self.live["hourly_curve"] = [row(12, 100), row(13, 100), row(14, 0)]
        result = estimate_pm25(LON, LAT, "2026-12-18T14:00:00Z", "road", self.live)
        self.assertEqual(result["pm25_ug_m3"], 0)
        self.assertEqual(result["quality"], "adequate")

    def test_recorded_observations_override_regional_curve(self):
        # The historical dataset was actually retrieved much later than its valid hours.
        later = [dict(s, pm25_ug_m3=200, observed_at_utc=LATER) for s in self.stations]
        snapshot = {**self.live, "data_mode": "recorded", "fetched_at_utc": "2026-12-19T16:00:00Z",
                    "station_series": self.stations + later, "hourly_curve": []}
        exact = estimate_pm25(LON, LAT, LATER, "road", snapshot)
        between = estimate_pm25(LON, LAT, "2026-12-18T13:00:00Z", "road", snapshot)
        earlier = estimate_pm25(LON, LAT, ANCHOR, "road", snapshot)
        self.assertAlmostEqual(earlier["pm25_ug_m3"], 100)
        self.assertAlmostEqual(exact["pm25_ug_m3"], 200)
        self.assertAlmostEqual(between["pm25_ug_m3"], 150)
        self.assertEqual(between["quality"], "adequate")
        self.assertTrue(any("recorded hourly station fields" in note for note in between["notes"]))

    def test_recorded_index_prefers_complete_duplicate_and_rejects_low_coverage(self):
        first = dict(self.stations[0], coverage_pct=75, sensor_id=10)
        preferred = dict(first, pm25_ug_m3=120, coverage_pct=100, sensor_id=11)
        low_coverage = dict(self.stations[1], coverage_pct=50)
        hours = recorded_hours([first, preferred, low_coverage])
        self.assertEqual(list(hours.values()), [{first["station_id"]: preferred}])

    def test_recorded_common_cohort_prevents_artificial_change(self):
        high = dict(self.stations[0], pm25_ug_m3=999)
        later = [dict(s, observed_at_utc=LATER) for s in self.stations[1:]]
        snapshot = {**self.live, "data_mode": "recorded", "station_series": [high] + self.stations[1:] + later}
        result = estimate_pm25(LON, LAT, "2026-12-18T13:00:00Z", "path", snapshot)
        self.assertAlmostEqual(result["pm25_ug_m3"], 100)
        self.assertEqual(result["station_count"], 2)
        self.assertEqual(result["quality"], "limited")
        self.assertTrue(any("Unmatched stations" in note for note in result["notes"]))

    def test_recorded_missing_hour_or_disjoint_cohort_is_unavailable(self):
        snapshot = {**self.live, "data_mode": "recorded", "station_series": self.stations}
        self.assertIsNone(estimate_pm25(LON, LAT, LATER, "path", snapshot)["pm25_ug_m3"])
        snapshot["station_series"] += [dict(s, observed_at_utc="2026-12-18T14:30:00Z") for s in self.stations]
        self.assertIsNone(estimate_pm25(LON, LAT, LATER, "path", snapshot)["pm25_ug_m3"])
        snapshot["station_series"] = self.stations + [dict(s, station_id=s["station_id"] + "-other", observed_at_utc=LATER) for s in self.stations]
        self.assertIsNone(estimate_pm25(LON, LAT, "2026-12-18T13:00:00Z", "path", snapshot)["pm25_ug_m3"])

    def test_recorded_old_snapshot_without_series_uses_its_saved_curve(self):
        snapshot = {**self.live, "data_mode": "recorded"}
        result = estimate_pm25(LON, LAT, LATER, "road", snapshot)
        self.assertAlmostEqual(result["pm25_ug_m3"], 150)
        self.assertTrue(any("Recorded snapshot" in note for note in result["notes"]))

    def test_recorded_series_is_checked_against_retrieval_time(self):
        later = [dict(s, observed_at_utc=LATER) for s in self.stations]
        snapshot = {**self.live, "data_mode": "recorded", "fetched_at_utc": "2026-12-18T13:00:00Z",
                    "station_series": self.stations + later}
        self.assertIsNone(estimate_pm25(LON, LAT, LATER, "road", snapshot)["pm25_ug_m3"])
