"""Prepare a measured-only air snapshot for a recorded route replay.

This creates the M1 snapshot, which M2/M3 can combine with verified routes and
the replay manifest. It preserves retrospective observation retrieval times.
"""

import argparse
from datetime import timedelta
import json
import math
from pathlib import Path
from typing import Any
from uuid import uuid4

from .assumptions import MODEL_VERSION, mode_assumptions
from .geo import (COLOCATED_DISTANCE_M, MONITOR_BUFFER_M, MONITOR_SEARCH_BOUNDS,
                  PILOT_BOUNDS, in_pilot, within_monitor_buffer)
from .providers import MIN_STATIONS, OPENAQ_URL, UNIT, distinct_monitor_locations, iso, load_validation_report, utc
from .temporal import recorded_hours


def build_recorded_snapshot(
    dataset: dict[str, Any], start_utc: str, end_utc: str, fetched_at_utc: str
) -> dict[str, Any]:
    """Select a complete fixed cohort and retain every original hourly interval."""
    if dataset.get("data_mode") != "recorded":
        raise ValueError("Measured recorded observations are required")
    start, end, fetched = map(utc, (start_utc, end_utc, fetched_at_utc))
    hour = timedelta(hours=1)
    if end <= start or (end - start) % hour or fetched < end:
        raise ValueError("Replay needs consecutive hourly labels and a genuine retrieval time after the observations")
    times = [start + i * hour for i in range((end - start) // hour + 1)]
    observations = [row for row in dataset["observations"]
                    if within_monitor_buffer(row.get("lon"), row.get("lat"))]
    hours = recorded_hours(observations)
    if any(stamp not in hours for stamp in times):
        raise ValueError("Recorded dataset is missing an hour in the requested replay window")

    common = set.intersection(*(set(hours[stamp]) for stamp in times))
    representatives = []
    for station_id in common:
        series = [hours[stamp][station_id] for stamp in times]
        if len({(row["lon"], row["lat"]) for row in series}) != 1:
            continue
        # Use the weakest hourly coverage to select a stable representative
        # across the whole replay window. Original observations remain intact.
        representatives.append(dict(series[0], coverage_pct=min(row.get("coverage_pct", 0) for row in series)))
    cohort = sorted(row["station_id"] for row in distinct_monitor_locations(representatives))
    if len(cohort) < MIN_STATIONS:
        raise ValueError("Insufficient complete and distinct monitoring sites for the replay window")

    stations = [hours[start][station_id] for station_id in cohort]
    station_series = [hours[stamp][station_id] for stamp in times for station_id in cohort]
    # The backend checks the hourly coverage even for measured-only replays.
    # This measured cohort mean supplies that curve. The recorded estimator
    # reads station_series at each time instead of scaling by the mean.
    curve = [{"time_utc": iso(stamp), "unit": UNIT,
              "pm25_ug_m3": math.fsum(hours[stamp][station_id]["pm25_ug_m3"] for station_id in cohort) / len(cohort)}
             for stamp in times]
    return {"snapshot_id": f"recorded-{start.date().isoformat()}-{uuid4().hex}",
            "data_mode": "recorded", "model_version": MODEL_VERSION,
            "anchor_utc": iso(start), "fetched_at_utc": iso(fetched), "stations": stations,
            "station_series": station_series, "hourly_curve": curve,
            "sources": dataset["sources"], "assumptions": mode_assumptions(),
            "warnings": ["Historical measured station fields selected for a fixed monitoring cohort.",
                         "Hourly concentrations are interval averages labelled by interval end.",
                         "The regional hourly curve is the recorded monitor mean used for coverage metadata."],
            "provenance": {"pilot_bounds": list(PILOT_BOUNDS), "monitor_bounds": list(MONITOR_SEARCH_BOUNDS),
                           "monitor_buffer_m": MONITOR_BUFFER_M, "colocated_distance_m": COLOCATED_DISTANCE_M,
                           "station_count_inside_pilot": sum(in_pilot(row["lon"], row["lat"]) for row in stations),
                           "hourly_curve_kind": "recorded_monitor_mean", "station_source": OPENAQ_URL,
                           "forecast_issued_at_utc": None, "station_hour_count": len(station_series),
                           "source_capture": dataset.get("provenance", {})}}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="Normalized recorded station-hour JSON")
    parser.add_argument("output", type=Path, help="Air-only recorded snapshot JSON")
    parser.add_argument("--start-utc", required=True)
    parser.add_argument("--end-utc", required=True)
    parser.add_argument("--fetched-at-utc", required=True)
    parser.add_argument("--validation-report", type=Path)
    args = parser.parse_args()
    dataset = json.loads(args.input.read_text(encoding="utf-8"))
    snapshot = build_recorded_snapshot(dataset, args.start_utc, args.end_utc, args.fetched_at_utc)
    if args.validation_report:
        snapshot["validation"] = load_validation_report(args.validation_report)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(snapshot, indent=2, ensure_ascii=False, allow_nan=False) + "\n", encoding="utf-8")
    print(f"Prepared {len(snapshot['stations'])} distinct monitoring sites and {len(snapshot['station_series'])} measured station-hours")
    print(f"Recorded air snapshot saved to {args.output}")


if __name__ == "__main__":
    main()
