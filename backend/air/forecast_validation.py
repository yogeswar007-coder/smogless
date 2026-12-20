"""Evaluate a previously captured CAMS-ratio forecast against later monitor hours."""

import argparse
from datetime import timedelta
import json
from pathlib import Path
from typing import Any

from .assumptions import MODEL_VERSION
from .providers import UNIT, iso, utc, valid_hourly_coverage, valid_pm25
from .temporal import regional_ratio
from .validate import error_metrics


def evaluate_forecast(snapshot: dict[str, Any], observations: dict[str, Any],
                      start_utc: str, end_utc: str) -> dict[str, Any]:
    """Compare anchored temporal predictions and persistence on identical station-hours."""
    if snapshot.get("data_mode") != "live" or snapshot.get("model_version") != MODEL_VERSION or observations.get("data_mode") != "recorded":
        raise ValueError("Use a historical capture of a live idw-v2 snapshot and recorded observations.")
    captured = utc(snapshot["fetched_at_utc"])
    anchor = utc(snapshot["anchor_utc"])
    start, end = utc(start_utc), utc(end_utc)
    retrieved = utc(observations["retrieved_at_utc"])
    hour = timedelta(hours=1)
    if start - hour < captured or end < start or end > retrieved or (end - start) % hour:
        raise ValueError("Evaluate only complete hourly intervals after forecast capture and before observation retrieval.")
    targets = [start + i * hour for i in range((end - start) // hour + 1)]
    cohort = {str(row["station_id"]): row for row in snapshot["stations"]}
    matched: dict[tuple[str, Any], dict[str, Any]] = {}
    for row in observations["observations"]:
        station_id = str(row["station_id"])
        station = cohort.get(station_id)
        stamp = utc(row["observed_at_utc"])
        if (station is None or stamp not in targets or row.get("sensor_id") != station.get("sensor_id")
                or (row.get("lon"), row.get("lat")) != (station.get("lon"), station.get("lat"))
                or row.get("unit") != UNIT or not valid_pm25(row.get("pm25_ug_m3"))
                or not valid_hourly_coverage(row.get("coverage_pct")) or utc(row["interval_start_utc"]) != stamp - hour):
            continue
        key = station_id, stamp
        if key not in matched or row["coverage_pct"] > matched[key]["coverage_pct"]:
            matched[key] = row

    per_hour = []
    all_rows = []
    for target in targets:
        ratio = regional_ratio(snapshot["hourly_curve"], anchor, target)
        rows = []
        if ratio is not None:
            for station_id, station in sorted(cohort.items()):
                observed = matched.get((station_id, target))
                reference = station.get("pm25_ug_m3")
                if observed is None or not valid_pm25(reference) or utc(station["observed_at_utc"]) != anchor:
                    continue
                rows.append({"station_id": station_id, "observed": observed["pm25_ug_m3"],
                             "predicted": reference * ratio, "persistence": reference})
        per_hour.append({"time_utc": iso(target), "lead_hours": (target - captured).total_seconds() / 3600,
                         "sample_count": len(rows), **error_metrics(rows, "predicted"),
                         "persistence": error_metrics(rows, "persistence")})
        all_rows.extend(rows)
    return {"method": "Captured CAMS ratio versus constant station concentration", "model_version": MODEL_VERSION,
            "data_mode": "recorded", "units": UNIT, "forecast_captured_at_utc": iso(captured),
            "anchor_utc": iso(anchor), "observations_retrieved_at_utc": iso(retrieved),
            "time_range_utc": [iso(start), iso(end)], "sources": snapshot["sources"],
            "sample_count": len(all_rows), "eligible_count": len(cohort) * len(targets),
            "station_count": len({row["station_id"] for row in all_rows}), **error_metrics(all_rows, "predicted"),
            "persistence": error_metrics(all_rows, "persistence"), "hours": per_hour,
            "notes": ["Only forecasts captured before the evaluated measurement intervals are used.",
                      "Forecast issuance time is unknown; lead time is measured from capture.",
                      "Temporal accuracy at known station locations, not unseen streets or inhaled-dose accuracy."]}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("observations", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--start-utc", required=True)
    parser.add_argument("--end-utc", required=True)
    args = parser.parse_args()
    report = evaluate_forecast(json.loads(args.snapshot.read_text()), json.loads(args.observations.read_text()),
                               args.start_utc, args.end_utc)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2, ensure_ascii=False, allow_nan=False) + "\n")
    print(f"Matched {report['sample_count']}/{report['eligible_count']} station-hours; forecast MAE {report['mae_ug_m3']}; persistence MAE {report['persistence']['mae_ug_m3']}")


if __name__ == "__main__":
    main()
