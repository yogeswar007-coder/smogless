"""Evaluate a fixed set of public Delhi trips against measured PM2.5 fields.

Run from the repository root with PYTHONPATH=backend python -m routing.benchmark.
Results contain real route estimates and belong in the ignored .local directory.
"""

from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError

from air.exposure import score_route
from air.geo import in_pilot
from .provider import MODE_PROFILES, build_route_provenance, get_candidate_routes
from .rank import summarize_comparison
from .segments import build_route, configured_run_speed_kmh, deduplicate_routes, haversine_m, validate_route

# Fixed before this ORS benchmark. Coordinates are the public landmarks in M4's UI.
LANDMARKS = {
    "india-gate": [77.2295, 28.6129],
    "lodhi-garden": [77.2197, 28.5918],
    "khan-market": [77.2273, 28.6003],
    "humayuns-tomb": [77.2507, 28.5933],
    "jln-stadium": [77.2344, 28.5828],
    "safdarjung-tomb": [77.2106, 28.5893],
}
PAIRS = (
    ("india-gate", "lodhi-garden"),
    ("khan-market", "safdarjung-tomb"),
    ("lodhi-garden", "india-gate"),
    ("india-gate", "humayuns-tomb"),
    ("india-gate", "khan-market"),
    ("khan-market", "jln-stadium"),
    ("lodhi-garden", "humayuns-tomb"),
    ("jln-stadium", "safdarjung-tomb"),
    ("humayuns-tomb", "khan-market"),
    ("safdarjung-tomb", "india-gate"),
)
SAVED_OSM_FILES = {
    PAIRS[0]: "india-gate_lodhi-garden.json",
    PAIRS[1]: "khan-market_safdarjung-tomb.json",
}


def evaluate_routes(routes: list[dict[str, Any]], snapshot: dict[str, Any],
                    day: str, mode: str) -> list[dict[str, Any]]:
    """Compare the same normalized candidates at all eight departure slots."""
    for route in routes:
        validate_route(route)
    first = datetime.fromisoformat(day + "T00:30:00+00:00")
    options = []
    for index in range(8):
        departure = (first + timedelta(minutes=30 * index)).isoformat().replace("+00:00", "Z")
        scores = [dict(score_route(route, departure, mode, snapshot), route_id=route["route_id"])
                  for route in routes]
        options.append(dict(departure_utc=departure, scores=scores,
                            **summarize_comparison(routes, scores, similar_threshold_pct=2)))
    return options


def saved_osm_routes(path: Path, mode: str) -> tuple[list[dict[str, Any]], dict[str, str]]:
    """Normalize M4's retrieved OSRM foot-route file, keeping its date precision."""
    if mode not in ("walk", "run"):
        raise ValueError("Saved OSRM routes use the foot profile only")
    raw = json.loads(path.read_text())
    routes = []
    for candidate in raw["routes"]:
        steps = [{"way_points": [i, i + 1], "duration": duration}
                 for i, duration in enumerate(candidate["segment_duration_s"])]
        routes.append(build_route(candidate["coordinates"], candidate["distance_m"],
                                  candidate["duration_s"], mode, "osrm-foot",
                                  raw_segments=[{"steps": steps}]))
    provenance = {"provider": raw["source"], "profile": "osrm-foot",
                  "retrieved_date_utc": raw["fetched_utc"], "attribution": raw["source"]}
    return deduplicate_routes(routes), provenance


def run_pace_sensitivity(routes: list[dict[str, Any]], snapshot: dict[str, Any],
                         day: str) -> dict[str, Any]:
    """Recompute timing at two illustrative paces while keeping breathing rate fixed."""
    result = {}
    for speed in (6, 10):
        revised = []
        for route in routes:
            ratio = route["distance_m"] * 3.6 / route["duration_s"] / speed
            revised.append(dict(route, duration_s=route["duration_s"] * ratio, run_speed_km_h=speed,
                                segments=[dict(segment, duration_s=segment["duration_s"] * ratio)
                                          for segment in route["segments"]]))
        result[str(speed)] = evaluate_routes(revised, snapshot, day, "run")
    return result


def run_case(pair: tuple[str, str], snapshot: dict[str, Any], day: str, mode: str,
             saved_osm_dir: Path | None = None) -> dict[str, Any]:
    start, end = (LANDMARKS[name] for name in pair)
    if not in_pilot(*start) or not in_pilot(*end):
        raise ValueError("Benchmark endpoints outside pilot")
    case: dict[str, Any] = {"pair": list(pair), "query": {"start": start, "end": end, "mode": mode}}
    try:
        if saved_osm_dir is None:
            routes = get_candidate_routes(start, end, mode)
            provenance = build_route_provenance(MODE_PROFILES[mode])
        else:
            routes, provenance = saved_osm_routes(saved_osm_dir / SAVED_OSM_FILES[pair], mode)
        case.update(routes=routes, route_provenance=provenance)
        if not routes:
            case.update(status="no_routes", options=[])
            return case
        case["options"] = evaluate_routes(routes, snapshot, day, mode)
        case["endpoint_snap_m"] = [
            {"route_id": route["route_id"],
             "start": haversine_m(*start, *route["geometry"]["coordinates"][0]),
             "end": haversine_m(*end, *route["geometry"]["coordinates"][-1])}
            for route in routes]
        case["unknown_road_length_fraction"] = {
            route["route_id"]: sum(segment["length_m"] for segment in route["segments"]
                                   if segment["road_class"] == "unknown") / route["distance_m"]
            for route in routes}
        if mode == "run":
            case["pace_sensitivity_options"] = run_pace_sensitivity(routes, snapshot, day)
        case["status"] = "scored"
    except HTTPError as exc:
        case.update(status="provider_error", http_status=exc.code, options=[])
    except (URLError, TimeoutError, ConnectionError):
        case.update(status="network_error", options=[])
    except (ValueError, KeyError, TypeError, OSError) as exc:
        case.update(status="invalid_route_or_input", error_type=type(exc).__name__, options=[])
    return case


def summarize(cases: list[dict[str, Any]]) -> dict[str, Any]:
    options = [option for case in cases for option in case["options"]]
    scores = [score for option in options for score in option["scores"]]
    comparable = [option for option in options if option["reduction_pct"] is not None]
    return {
        "case_statuses": dict(Counter(case["status"] for case in cases)),
        "candidate_counts": dict(Counter(len(case.get("routes", [])) for case in cases)),
        "departure_slots_scored": len(options),
        "estimate_quality_counts": dict(Counter(score["quality"] for score in scores)),
        "incomplete_departures": sum(option["incomplete"] for option in options),
        "comparable_departures": len(comparable),
        "different_lowest_dose_route": sum(option["fastest_route_id"] != option["lowest_dose_route_id"]
                                           for option in comparable),
        "positive_reduction_departures": sum(option["reduction_pct"] > 0 for option in comparable),
        "mean_reduction_pct": (sum(option["reduction_pct"] for option in comparable) / len(comparable)
                               if comparable else None),
        "max_reduction_pct": max((option["reduction_pct"] for option in comparable), default=None),
    }


def write_report(path: Path, report: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(report, indent=2, ensure_ascii=False, allow_nan=False) + "\n")
    temporary.replace(path)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--date-local", required=True, type=lambda value: datetime.strptime(value, "%Y-%m-%d").date().isoformat())
    parser.add_argument("--mode", choices=tuple(MODE_PROFILES), default="run")
    parser.add_argument("--saved-osm-dir", type=Path, help="Evaluate only the two previously saved foot trips")
    args = parser.parse_args()
    snapshot = json.loads(args.snapshot.read_text())
    if snapshot.get("data_mode") != "recorded" or not snapshot.get("station_series"):
        parser.error("Use a measured-only recorded snapshot")
    if not args.saved_osm_dir and not os.environ.get("ORS_API_KEY", "").strip():
        parser.error("Load ORS_API_KEY from your local environment first")
    pairs = tuple(SAVED_OSM_FILES) if args.saved_osm_dir else PAIRS
    report = {"snapshot_id": snapshot["snapshot_id"], "model_version": snapshot["model_version"],
              "date_local": args.date_local, "mode": args.mode,
              "run_speed_km_h": configured_run_speed_kmh() if args.mode == "run" else None,
              "route_source": "saved_osrm_foot" if args.saved_osm_dir else "OpenRouteService",
              "started_at_utc": datetime.now(timezone.utc).isoformat(),
              "planned_pairs": pairs, "cases": [], "summary": summarize([])}
    write_report(args.output, report)
    for pair in pairs:
        case = run_case(pair, snapshot, args.date_local, args.mode, args.saved_osm_dir)
        report["cases"].append(case)
        report["summary"] = summarize(report["cases"])
        write_report(args.output, report)
        print(f"{' → '.join(pair)}: {case['status']}, {len(case.get('routes', []))} routes", flush=True)
    print(json.dumps(report["summary"], indent=2))


if __name__ == "__main__":
    main()
