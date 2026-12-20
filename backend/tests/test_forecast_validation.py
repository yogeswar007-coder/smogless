import unittest

from air.forecast_validation import evaluate_forecast


class ForecastValidationTests(unittest.TestCase):
    def test_captured_forecast_and_persistence_use_same_observation(self):
        station = {"station_id": "1", "sensor_id": 2, "lon": 77.2, "lat": 28.6,
                   "observed_at_utc": "2026-12-19T00:00:00Z", "pm25_ug_m3": 100}
        snapshot = {"data_mode": "live", "model_version": "idw-v2", "fetched_at_utc": "2026-12-19T00:15:00Z",
                    "anchor_utc": "2026-12-19T00:00:00Z", "stations": [station], "sources": ["Test"],
                    "hourly_curve": [{"time_utc": f"2026-12-19T0{i}:00:00Z", "pm25_ug_m3": value}
                                     for i, value in enumerate([50, 60, 75])]}
        observed = dict(station, observed_at_utc="2026-12-19T02:00:00Z", interval_start_utc="2026-12-19T01:00:00Z",
                        pm25_ug_m3=140, coverage_pct=100, unit="µg/m³")
        data = {"data_mode": "recorded", "retrieved_at_utc": "2026-12-19T03:00:00Z",
                "observations": [observed, dict(observed, sensor_id=99, pm25_ug_m3=999)]}
        report = evaluate_forecast(snapshot, data, "2026-12-19T02:00:00Z", "2026-12-19T02:00:00Z")
        self.assertEqual(report["sample_count"], 1)
        self.assertEqual(report["mae_ug_m3"], 10)
        self.assertEqual(report["persistence"]["mae_ug_m3"], 40)
        with self.assertRaises(ValueError):
            evaluate_forecast(snapshot, data, "2026-12-19T01:00:00Z", "2026-12-19T01:00:00Z")
