"""Checks for station holdout isolation, common-fold baselines and metrics."""

from copy import deepcopy
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from air.providers import load_validation_report
from air.validate import error_metrics, evaluate_station_holdouts, observation_sensitivity, validation_summary


HOUR = "2026-12-17T00:30:00Z"
NEXT = "2026-12-17T01:30:00Z"


def observation(station_id, latitude, value, time=HOUR, **extra):
    return {"station_id": station_id, "lon": 77.21, "lat": latitude, "pm25_ug_m3": value,
            "observed_at_utc": time, **extra}


def fold(report, station_id, time=HOUR):
    return next(row for row in report["rows"] if row["station_id"] == station_id and row["time_utc"] == time)


class ValidationTests(unittest.TestCase):
    def setUp(self):
        self.data = {"data_mode": "synthetic", "sources": ["Synthetic unit test"], "observations": [
            observation("target", 28.61, 150), observation("near", 28.62, 100),
            observation("far", 28.59, 200)]}

    def test_known_held_out_prediction_and_baselines(self):
        report = evaluate_station_holdouts(self.data)
        target = fold(report, "target")
        # Distances have a 1:2 ratio, so IDW uses 80% and 20% weights.
        self.assertAlmostEqual(target["predicted"], 120)
        self.assertAlmostEqual(target["error_ug_m3"], -30)
        self.assertAlmostEqual(target["local_mean_predicted"], 150)
        self.assertEqual(target["nearest_predicted"], 100)
        self.assertEqual(target["training_station_ids"], ["near", "far"])
        self.assertEqual(report["sample_count"], 3)

    def test_target_and_other_times_cannot_leak_into_own_prediction(self):
        initial = fold(evaluate_station_holdouts(self.data), "target")
        self.data["observations"][0]["pm25_ug_m3"] = 999
        self.data["observations"].append(observation("another-hour", 28.610001, 900, NEXT))
        changed = fold(evaluate_station_holdouts(self.data), "target")
        self.assertEqual(changed["predicted"], initial["predicted"])
        self.assertEqual(changed["nearest_predicted"], initial["nearest_predicted"])
        self.assertEqual(changed["local_mean_predicted"], initial["local_mean_predicted"])
        self.assertNotIn("target", changed["training_station_ids"])

    def test_coincident_location_does_not_leak_into_validation(self):
        self.data["observations"][0]["coverage_pct"] = 100
        self.data["observations"].append(observation("same-location", 28.610001, 999, coverage_pct=75))
        report = evaluate_station_holdouts(self.data)
        target = fold(report, "target")
        self.assertAlmostEqual(target["predicted"], 120)
        self.assertNotIn("same-location", target["training_station_ids"])
        self.assertEqual(report["eligible_station_hour_count"], 3)
        self.assertEqual(report["colocated_station_hours_removed"], 1)

    def test_buffer_stations_are_training_only(self):
        dataset = {"data_mode": "synthetic", "observations": [
            observation("target", 28.575, 150), observation("pilot", 28.585, 100),
            observation("buffer", 28.565, 200), observation("outside-buffer", 28.49, 900)]}
        report = evaluate_station_holdouts(dataset)
        result = fold(report, "target")
        self.assertAlmostEqual(result["predicted"], 150)
        self.assertIn("buffer", result["training_station_ids"])
        self.assertEqual(report["eligible_station_count"], 2)
        self.assertEqual(report["outside_pilot_station_hour_count"], 1)
        self.assertEqual(report["discarded_input_count"], 1)
        self.assertNotIn("buffer", {row["station_id"] for row in report["rows"] + report["excluded_rows"]})

    def test_metrics_from_the_same_rows_and_null_when_unavailable(self):
        report = evaluate_station_holdouts(self.data)
        rows = report["rows"]
        errors = [row["predicted"] - row["observed"] for row in rows]
        self.assertAlmostEqual(report["mae_ug_m3"], sum(map(abs, errors)) / len(errors))
        self.assertAlmostEqual(report["rmse_ug_m3"], math.sqrt(sum(error**2 for error in errors) / len(errors)))
        self.assertEqual(report["baselines"]["local_mean"], error_metrics(rows, "local_mean_predicted"))
        self.assertEqual(report["baselines"]["nearest_station"], error_metrics(rows, "nearest_predicted"))
        self.data["observations"] = self.data["observations"][:1]
        result = evaluate_station_holdouts(self.data)
        self.assertEqual(result["sample_count"], 0)
        self.assertEqual(result["excluded_count"], 1)
        self.assertEqual(result["prediction_coverage_pct"], 0)
        self.assertIsNone(result["mae_ug_m3"])
        self.assertIsNone(result["baseline_mae_ug_m3"])
        self.assertIsNone(result["rmse_ug_m3"])
        self.assertIsNone(result["excluded_rows"][0]["predicted"])

    def test_public_summary_preserves_aggregate_metrics_without_observations(self):
        with self.assertRaises(ValueError):
            validation_summary(evaluate_station_holdouts(self.data))
        report = evaluate_station_holdouts(dict(self.data, data_mode="recorded"))
        summary = validation_summary(report)
        self.assertEqual(summary["sample_count"], len(report["rows"]))
        self.assertEqual(summary["mae_ug_m3"], report["mae_ug_m3"])
        self.assertEqual(summary["rmse_ug_m3"], report["rmse_ug_m3"])
        self.assertEqual(summary["rows"], [])
        self.assertNotIn("excluded_rows", summary)
        with TemporaryDirectory() as folder:
            path = Path(folder) / "summary.json"
            path.write_text(json.dumps(summary))
            self.assertEqual(load_validation_report(path), summary)
            path.write_text(json.dumps(dict(summary, summary_only=False)))
            with self.assertRaises(ValueError):
                load_validation_report(path)
            path.write_text(json.dumps(dict(summary, station_count=0)))
            with self.assertRaises(ValueError):
                load_validation_report(path)

    def test_filters_invalid_and_duplicate_observations_before_folds(self):
        self.data["observations"] += [observation("bad", 28.61, -5), observation("coverage", 28.60, 99, coverage_pct=50),
                                      observation("unit", 28.60, 99, unit="ppm"), observation("near", 28.62, 100)]
        report = evaluate_station_holdouts(self.data)
        self.assertEqual(report["eligible_station_hour_count"], 3)
        self.assertEqual(report["discarded_input_count"], 4)
        self.assertEqual(report["sample_count"], 3)
        self.assertEqual(report["data_mode"], "synthetic")

    def test_power_sensitivity_keeps_evaluation_folds(self):
        first = evaluate_station_holdouts(self.data, power=1)
        second = evaluate_station_holdouts(self.data, power=3)
        self.assertEqual([(row["station_id"], row["time_utc"]) for row in first["rows"]],
                         [(row["station_id"], row["time_utc"]) for row in second["rows"]])
        self.assertEqual(first["baselines"], second["baselines"])
        self.assertNotEqual(fold(first, "target")["predicted"], fold(second, "target")["predicted"])

    def test_anomaly_sensitivity_uses_matched_folds_without_mutating_input(self):
        self.data["observations"].append(observation("fourth", 28.63, 100))
        original = deepcopy(self.data)
        report = evaluate_station_holdouts(self.data)
        sensitivity = observation_sensitivity(self.data, report, "target", HOUR)
        self.assertEqual(sensitivity["omitted_values_ug_m3"], [150])
        self.assertEqual(sensitivity["sample_count_without_observation"], 3)
        self.assertEqual(sensitivity["matched_sample_count"], 3)
        self.assertEqual(self.data, original)
        self.assertEqual(report["sample_count"], 4)

    def test_no_live_or_unknown_source_mode(self):
        self.data["data_mode"] = "live"
        with self.assertRaises(ValueError):
            evaluate_station_holdouts(self.data)
