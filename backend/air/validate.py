"""Leave-one-station-out evaluation of the measured-hour spatial model.

Run from the repository root with:
    python -m backend.air.validate INPUT.json REPORT.json
INPUT contains normalized recorded station-hour observations and source metadata.
"""

import argparse
from datetime import datetime, timezone
import hashlib
import json
import math
from pathlib import Path
from typing import Any, Sequence

from .assumptions import MODEL_VERSION
from .geo import COLOCATED_DISTANCE_M, MONITOR_BUFFER_M, PILOT_BOUNDS, haversine_m, in_pilot, within_monitor_buffer
from .model import IDW_POWER, NEIGHBOR_COUNT, SEARCH_RADIUS_M, aligned_candidates, interpolate_background
from .providers import UNIT, distinct_monitor_locations, iso, utc
from .temporal import recorded_hours


def error_metrics(rows: Sequence[dict[str, Any]], prediction_key: str) -> dict[str, float | None]:
    """Compute equal-weight station-hour errors from completed predictions."""
    errors = [row[prediction_key] - row["observed"] for row in rows]
    if not errors:
        return {"mae_ug_m3": None, "rmse_ug_m3": None, "bias_ug_m3": None}
    count = len(errors)
    return {"mae_ug_m3": math.fsum(abs(error) for error in errors) / count,
            "rmse_ug_m3": math.sqrt(math.fsum(error**2 for error in errors) / count),
            "bias_ug_m3": math.fsum(errors) / count}


def validation_summary(report: dict[str, Any]) -> dict[str, Any]:
    """Export aggregate research results without individual station-hour records."""
    rows = report["rows"]
    if report["data_mode"] != "recorded" or not rows or report["sample_count"] != len(rows):
        raise ValueError("A completed recorded validation report is required")
    keys = ("method", "data_mode", "model_version", "units", "sources", "evaluated_at_utc",
            "time_range_utc", "sample_count", "station_count", "eligible_station_hour_count",
            "excluded_count", "prediction_coverage_pct", "quality_counts", "baseline_method",
            "baseline_mae_ug_m3", "baseline_rmse_ug_m3", "baselines", "notes")
    summary = {key: report[key] for key in keys}
    summary.update(error_metrics(rows, "predicted"))
    summary["summary_only"] = True
    summary["rows"] = []  # Preserve the frontend's existing validation shape.
    summary["notes"] = [*report["notes"], "Published aggregate metrics only; individual evaluation rows are retained locally."]
    return summary


def evaluate_station_holdouts(
    dataset: dict[str, Any],
    *,
    power: float = IDW_POWER,
    max_neighbors: int = NEIGHBOR_COUNT,
    radius_m: float = SEARCH_RADIUS_M,
) -> dict[str, Any]:
    """Evaluate in-pilot holdouts, allowing the monitoring buffer in training."""
    mode = dataset["data_mode"]
    if mode not in ("recorded", "synthetic"):
        raise ValueError("Validation data must be recorded station observations or labelled synthetic tests.")
    if (not math.isfinite(power) or power <= 0 or not math.isfinite(radius_m) or radius_m <= 0
            or type(max_neighbors) is not int or max_neighbors < 2):
        raise ValueError("Invalid IDW validation parameters.")
    observations = dataset["observations"]
    # Keep the monitoring region consistent with live ingestion. The hourly
    # index also checks observation validity and completeness.
    eligible = [row for row in observations if isinstance(row, dict)
                and within_monitor_buffer(row.get("lon"), row.get("lat"))]
    hours = recorded_hours(eligible)
    targets = {stamp: distinct_monitor_locations([row for row in stations.values() if in_pilot(row["lon"], row["lat"])])
               for stamp, stations in hours.items()}
    targets = {stamp: rows for stamp, rows in targets.items() if rows}
    rows = []
    excluded = []

    for stamp, held_out_rows in sorted(targets.items()):
        time_utc = iso(stamp)
        for held_out in sorted(held_out_rows, key=lambda row: row["station_id"]):
            station_id = held_out["station_id"]
            lon, lat = held_out["lon"], held_out["lat"]
            # Exclude coincident locations so a fold always tests spatial
            # interpolation using observations at other coordinates.
            training = [row for key, row in hours[stamp].items() if key != station_id
                        and haversine_m(lon, lat, row["lon"], row["lat"]) > COLOCATED_DISTANCE_M]
            result = interpolate_background(lon, lat, training, time_utc, power=power,
                                            max_neighbors=max_neighbors, radius_m=radius_m)
            observed = held_out["pm25_ug_m3"]
            fold = {"station_id": station_id, "station_name": held_out.get("name", station_id),
                    "time_utc": time_utc, "observed": observed, "predicted": result["pm25_ug_m3"],
                    "nearest_station_m": result["nearest_station_m"], "station_count": result["station_count"],
                    "quality": result["quality"], "notes": result["notes"]}
            if result["pm25_ug_m3"] is None:
                excluded.append(fold)
                continue
            candidates = aligned_candidates(lon, lat, training, stamp)
            neighbors = [item for item in candidates if item[0] <= radius_m][:max_neighbors]
            # Both baselines get precisely the same available local monitors.
            fold["training_station_ids"] = [station["station_id"] for _, station in neighbors]
            fold["local_mean_predicted"] = math.fsum(station["pm25_ug_m3"] for _, station in neighbors) / len(neighbors)
            fold["nearest_predicted"] = neighbors[0][1]["pm25_ug_m3"]
            fold["error_ug_m3"] = result["pm25_ug_m3"] - observed
            rows.append(fold)

    times = sorted(targets)
    eligible_count = sum(len(group) for group in targets.values())
    unique_count = sum(len(group) for group in hours.values())
    distinct_site_hours = sum(len(distinct_monitor_locations(list(group.values()))) for group in hours.values())
    local_mean = error_metrics(rows, "local_mean_predicted")
    nearest = error_metrics(rows, "nearest_predicted")
    quality_metrics = {}
    for quality in ("adequate", "limited"):
        subset = [row for row in rows if row["quality"] == quality]
        quality_metrics[quality] = {"sample_count": len(subset), **error_metrics(subset, "predicted")}
    return {
        "method": "Leave-one-station-out IDW at aligned measured hours",
        "data_mode": mode, "model_version": MODEL_VERSION, "units": UNIT,
        "sources": dataset.get("sources", []), "evaluated_at_utc": iso(datetime.now(timezone.utc)),
        "time_range_utc": [iso(times[0]), iso(times[-1])] if times else None,
        "parameters": {"power": power, "max_neighbors": max_neighbors, "radius_m": radius_m},
        "pilot_bounds": list(PILOT_BOUNDS), "monitor_buffer_m": MONITOR_BUFFER_M,
        "colocated_distance_m": COLOCATED_DISTANCE_M,
        "input_record_count": len(observations), "eligible_station_hour_count": eligible_count,
        "discarded_input_count": len(observations) - unique_count,
        "training_site_hour_count": distinct_site_hours,
        "outside_pilot_station_hour_count": sum(not in_pilot(row["lon"], row["lat"])
                                                for group in hours.values() for row in group.values()),
        "colocated_station_hours_removed": unique_count - distinct_site_hours,
        "eligible_station_count": len({row["station_id"] for group in targets.values() for row in group}),
        "eligible_hour_count": len(targets), "sample_count": len(rows),
        "station_count": len({row["station_id"] for row in rows}),
        "evaluated_hour_count": len({row["time_utc"] for row in rows}),
        "excluded_count": len(excluded),
        "prediction_coverage_pct": 100 * len(rows) / eligible_count if eligible_count else None,
        "quality_counts": {"adequate": sum(row["quality"] == "adequate" for row in rows),
                           "limited": sum(row["quality"] == "limited" for row in rows),
                           "unavailable": len(excluded)},
        "quality_metrics": quality_metrics,
        **error_metrics(rows, "predicted"),
        "baseline_method": "Unweighted mean of the same local training stations",
        "baseline_mae_ug_m3": local_mean["mae_ug_m3"], "baseline_rmse_ug_m3": local_mean["rmse_ug_m3"],
        "baselines": {"local_mean": local_mean, "nearest_station": nearest},
        "rows": rows, "excluded_rows": excluded,
        "notes": ["All successful station-hour folds carry equal weight. Positive bias denotes overestimation.",
                  "Baselines use exactly the same successful folds and local training stations as IDW.",
                  "Held-out targets are inside the service area; nearby buffer monitors can contribute to training.",
                  "Held-out locations and other monitors within 1 m of them are excluded from training.",
                  "Quality subgroup errors are descriptive and do not calibrate confidence probabilities.",
                  "This measures background station interpolation error at aligned measured hours. "
                  "Street-level, forecast and inhaled-dose accuracy remain unevaluated."],
    }


def observation_sensitivity(dataset: dict[str, Any], primary: dict[str, Any], station_id: str, time_utc: str) -> dict[str, Any]:
    """Explore omitting a previously identified station-hour on matched folds."""
    stamp = utc(time_utc)
    kept = []
    omitted = []
    for row in dataset["observations"]:
        try:
            matches = row["station_id"] == station_id and utc(row["observed_at_utc"]) == stamp
        except (KeyError, TypeError, ValueError, AttributeError):
            matches = False
        if matches:
            omitted.append(row)
        else:
            kept.append(row)
    if not omitted:
        raise ValueError("Sensitivity observation was not found in the input dataset.")

    alternative = evaluate_station_holdouts(dict(dataset, observations=kept), **primary["parameters"])
    primary_rows = {(row["station_id"], row["time_utc"]): row for row in primary["rows"]}
    alternative_rows = {(row["station_id"], row["time_utc"]): row for row in alternative["rows"]}
    common = sorted(primary_rows.keys() & alternative_rows.keys())
    return {"omitted_station_id": station_id, "omitted_time_utc": iso(stamp),
            "omitted_values_ug_m3": [row.get("pm25_ug_m3") for row in omitted],
            "sample_count_without_observation": alternative["sample_count"],
            "metrics_without_observation": error_metrics(alternative["rows"], "predicted"),
            "matched_sample_count": len(common),
            "original_matched_metrics": error_metrics([primary_rows[key] for key in common], "predicted"),
            "omitted_matched_metrics": error_metrics([alternative_rows[key] for key in common], "predicted"),
            "note": "Exploratory sensitivity only. The primary evaluation retains the observation."}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="Normalized station-hour dataset JSON")
    parser.add_argument("output", type=Path, help="Validation report JSON")
    parser.add_argument("--omit-for-sensitivity", nargs=2, metavar=("STATION_ID", "TIME_UTC"),
                        help="Evaluate the influence of one identified observation without changing the primary report")
    parser.add_argument("--summary-output", type=Path, help="Export aggregate recorded validation metrics for deployment")
    args = parser.parse_args()
    source = args.input.read_bytes()
    dataset = json.loads(source)
    report = evaluate_station_holdouts(dataset)
    report["dataset_sha256"] = hashlib.sha256(source).hexdigest()
    report["power_sensitivity"] = []
    for power in (1.0, IDW_POWER, 3.0):
        evaluation = report if power == IDW_POWER else evaluate_station_holdouts(dataset, power=power)
        report["power_sensitivity"].append({"power": power, **{
            key: evaluation[key] for key in ("sample_count", "mae_ug_m3", "rmse_ug_m3", "prediction_coverage_pct")}})
    report["notes"].append("IDW power 2 was fixed before evaluation. Power sensitivity uses the same dataset and is exploratory.")
    if args.omit_for_sensitivity:
        report["observation_sensitivity"] = observation_sensitivity(dataset, report, *args.omit_for_sensitivity)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2, ensure_ascii=False, allow_nan=False) + "\n", encoding="utf-8")
    if args.summary_output:
        summary = validation_summary(report)
        args.summary_output.parent.mkdir(parents=True, exist_ok=True)
        args.summary_output.write_text(json.dumps(summary, indent=2, ensure_ascii=False, allow_nan=False) + "\n", encoding="utf-8")
    print(f"Evaluated {report['sample_count']} of {report['eligible_station_hour_count']} station-hour folds")
    print(f"IDW MAE {report['mae_ug_m3']} µg/m³; RMSE {report['rmse_ug_m3']} µg/m³")
    print(f"Report saved to {args.output}")


if __name__ == "__main__":
    main()
