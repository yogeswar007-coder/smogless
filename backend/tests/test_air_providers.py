"""Small tests covering the data boundaries of the air ingestion adapter."""
from datetime import datetime, timezone
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from air import providers
from air.geo import MONITOR_SEARCH_BOUNDS, PILOT_BOUNDS
from api.service import validate_snapshot


class AirProviderTests(unittest.TestCase):
    def setUp(self):
        self.station = {"station_id": "1", "name": "Synthetic monitor", "lon": 77.21,
                        "lat": 28.61, "sensor_id": 10, "provider": "Test", "licenses": None}
        self.hour = {"parameter": {"id": 2, "units": "µg/m³"}, "value": 100,
                     "flagInfo": {"hasFlags": False}, "coverage": {"percentCoverage": 75},
                     "period": {"datetimeFrom": {"utc": "2026-12-18T11:30:00Z"},
                                "datetimeTo": {"utc": "2026-12-18T12:30:00Z"}}}
        self.forecast = {"utc_offset_seconds": 0, "hourly_units": {"pm2_5": "μg/m³"},
                         "hourly": {"time": [f"2026-12-{day}T{hour:02}:00" for day in (18, 19) for hour in range(24)],
                                    "pm2_5": [100] * 48}}
        self.now = datetime(2026, 12, 18, 14, tzinfo=timezone.utc)

    def test_filter_invalid_station_rows(self):
        rows = [self.hour, dict(self.hour, value=-1), dict(self.hour, value=None),
                dict(self.hour, flagInfo={"hasFlags": True}),
                dict(self.hour, coverage={"percentCoverage": 50}),
                dict(self.hour, value=0)]
        normalized = providers.normalize_hours(self.station, rows)
        self.assertEqual([row["pm25_ug_m3"] for row in normalized], [100, 0])
        self.assertEqual(normalized[0]["observed_at_utc"], "2026-12-18T12:30:00Z")
        self.assertEqual(normalized[0]["interval_start_utc"], "2026-12-18T11:30:00Z")

    def test_anchor_uses_distinct_aligned_fresh_monitors(self):
        row = providers.normalize_hours(self.station, [self.hour])[0]
        observations = [row, dict(row, station_id="2", lon=77.22), dict(row, station_id="3", lat=28.62),
                        dict(row, observed_at_utc="2026-12-18T13:30:00Z")]
        anchor, stations = providers.select_anchor(observations, self.now)
        self.assertEqual(providers.iso(anchor), "2026-12-18T12:30:00Z")
        self.assertEqual(len(stations), 3)
        with self.assertRaises(ValueError):
            providers.select_anchor([row, row, row], self.now)
        with self.assertRaises(ValueError):
            providers.select_anchor(observations, datetime(2026, 12, 18, 17, tzinfo=timezone.utc))

    def test_forecast_rejects_missing_and_non_hourly_values(self):
        self.assertEqual(len(providers.normalize_forecast(self.forecast)), 48)
        self.forecast["hourly"]["pm2_5"][0] = None
        with self.assertRaises(ValueError):
            providers.normalize_forecast(self.forecast)
        self.forecast["hourly"]["pm2_5"][0] = 100
        self.forecast["hourly"]["time"][1] = "2026-12-18T00:30"
        with self.assertRaises(ValueError):
            providers.normalize_forecast(self.forecast)

    def test_snapshot_matches_backend_contract(self):
        row = providers.normalize_hours(self.station, [self.hour])[0]
        observations = [dict(row, station_id=str(i), lon=77.21 + i * .005) for i in range(3)]
        snapshot = providers.assemble_snapshot(observations, self.forecast, self.now)
        with patch("api.service.time.time", return_value=self.now.timestamp()):
            self.assertEqual(validate_snapshot(snapshot, "live"), self.now.timestamp())
        self.assertIsNone(snapshot["provenance"]["forecast_issued_at_utc"])
        self.assertEqual(snapshot["model_version"], "idw-v2")
        self.assertEqual(snapshot["provenance"]["pilot_bounds"], list(PILOT_BOUNDS))

    def test_discovery_uses_buffer_bounding_box(self):
        with patch.object(providers, "openaq_rows", return_value=[]) as request:
            providers.discover_stations("test-key")
        request.assert_called_once_with("locations", {"bbox": ",".join(map(str, MONITOR_SEARCH_BOUNDS)),
                                                       "parameters_id": 2}, "test-key")
        self.assertLess(MONITOR_SEARCH_BOUNDS[0], PILOT_BOUNDS[0])
        self.assertGreater(MONITOR_SEARCH_BOUNDS[2], PILOT_BOUNDS[2])

    def test_monitor_filter_accepts_buffer_and_rejects_far_bbox_corner(self):
        def location(station_id, lon, lat, **extra):
            return {"id": station_id, "name": str(station_id), "isMobile": False, "isMonitor": True,
                    "coordinates": {"longitude": lon, "latitude": lat}, "provider": {"name": "Test"},
                    "sensors": [{"id": station_id, "parameter": {"id": 2, "units": "µg/m³"}}], **extra}
        stations = providers.monitor_sensors([
            location(1, 77.21, 28.61), location(2, 77.25, 28.565),
            location(3, MONITOR_SEARCH_BOUNDS[0], MONITOR_SEARCH_BOUNDS[1]),
            location(4, 77.35, 28.61), location(5, 77.21, 28.61, isMonitor=False),
        ])
        self.assertEqual([row["station_id"] for row in stations], ["1", "2"])

    def test_select_anchor_requires_three_physical_locations(self):
        row = providers.normalize_hours(self.station, [self.hour])[0]
        duplicate = dict(row, station_id="2", lon=77.210001, sensor_id=11, coverage_pct=100)
        third = dict(row, station_id="3", lon=77.22)
        with self.assertRaises(ValueError):
            providers.select_anchor([row, duplicate, third], self.now)
        outside = dict(row, station_id="4", lat=28.56)
        anchor, stations = providers.select_anchor([row, duplicate, third, outside], self.now)
        self.assertEqual([station["station_id"] for station in stations], ["2", "3", "4"])
        self.assertEqual(providers.iso(anchor), row["observed_at_utc"])

    def test_missing_key_fails_without_network(self):
        with patch.dict("os.environ", {"OPENAQ_API_KEY": ""}):
            with self.assertRaisesRegex(ValueError, "OPENAQ_API_KEY"):
                providers.fetch_snapshot()

    def test_on_demand_fallback_retains_quality_and_source_provenance(self):
        stations = [dict(self.station, station_id=str(i), sensor_id=i, lon=77.21 + i * .005,
                         location_last_utc="2026-12-18T12:30:00Z") for i in range(1, 5)]
        stale = dict(self.hour, period={"datetimeFrom": {"utc": "2026-12-18T09:30:00Z"},
                                       "datetimeTo": {"utc": "2026-12-18T10:30:00Z"}})

        def rows(path, params, key):
            if path.endswith("/measurements/hourly"):
                return [dict(self.hour, coverage={"percentCoverage": 50})] if path.startswith("sensors/4/") else [self.hour]
            return [stale]

        with patch.dict("os.environ", {"OPENAQ_API_KEY": "test-key", "AIR_VALIDATION_REPORT_PATH": ""}), \
                patch.object(providers, "discover_stations", return_value=[]), \
                patch.object(providers, "monitor_sensors", return_value=stations), \
                patch.object(providers, "openaq_rows", side_effect=rows) as request, \
                patch.object(providers, "fetch_forecast", return_value=self.forecast), \
                patch.object(providers, "datetime", wraps=datetime) as clock:
            clock.now.return_value = self.now
            snapshot = providers.fetch_snapshot()
            self.assertEqual(request.call_count, 8)
            self.assertEqual(snapshot["anchor_utc"], "2026-12-18T12:30:00Z")
            self.assertEqual([s["station_id"] for s in snapshot["stations"]], ["1", "2", "3"])
            self.assertEqual(snapshot["provenance"]["station_hour_endpoint"], "measurements/hourly")
            self.assertTrue(all(s["source_request"]["url"].endswith("/measurements/hourly") for s in snapshot["stations"]))
            self.assertTrue(any("on-demand" in warning for warning in snapshot["warnings"]))
            with patch("api.service.time.time", return_value=self.now.timestamp()):
                validate_snapshot(snapshot, "live")
            # Both endpoints failing to provide a usable cohort must fail closed.
            request.side_effect = None
            request.return_value = [stale]
            with self.assertRaises(providers.InsufficientStationCoverage):
                providers.fetch_snapshot()

    def test_refresh_attaches_only_compatible_validation_report(self):
        row = providers.normalize_hours(self.station, [self.hour])[0]
        observations = [dict(row, station_id=str(i), lon=77.21 + i * .005) for i in range(3)]
        report = {"data_mode": "recorded", "model_version": "idw-v2", "units": "µg/m³",
                  "sample_count": 1, "mae_ug_m3": 1.0, "rmse_ug_m3": 1.0,
                  "rows": [{"station_id": "test", "observed": 10, "predicted": 11}]}
        with TemporaryDirectory() as folder:
            path = Path(folder) / "validation.json"
            path.write_text(json.dumps(report))
            with patch.dict("os.environ", {"OPENAQ_API_KEY": "test-key", "AIR_VALIDATION_REPORT_PATH": str(path)}), \
                    patch.object(providers, "discover_stations", return_value=[]), \
                    patch.object(providers, "monitor_sensors", return_value=[dict(self.station, location_last_utc=self.hour["period"]["datetimeTo"]["utc"])]), \
                    patch.object(providers, "fetch_station_hours", return_value=observations) as hours, \
                    patch.object(providers, "fetch_forecast", return_value=self.forecast), \
                    patch.object(providers, "datetime", wraps=datetime) as clock:
                clock.now.return_value = self.now
                snapshot = providers.fetch_snapshot()
                self.assertEqual(snapshot["validation"], report)
                self.assertEqual(snapshot["provenance"]["station_hour_endpoint"], "hours")
                self.assertEqual(hours.call_count, 1)
                self.assertNotIn("on_demand", hours.call_args.kwargs)
                path.write_text(json.dumps(dict(report, model_version="idw-v1")))
                snapshot = providers.fetch_snapshot()
                self.assertNotIn("validation", snapshot)
                self.assertTrue(any("validation report" in warning for warning in snapshot["warnings"]))
                path.write_text(json.dumps(dict(report, data_mode="synthetic")))
                snapshot = providers.fetch_snapshot()
                self.assertNotIn("validation", snapshot)
                self.assertEqual(len(snapshot["stations"]), 3)
