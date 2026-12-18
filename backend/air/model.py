"""Spatial and temporal PM2.5 estimates from normalized snapshots."""

import math
from datetime import datetime, timedelta
from typing import Any, Literal, Sequence, TypedDict

from .geo import EARTH_RADIUS_M, MONITOR_BUFFER_M, PILOT_BOUNDS, haversine_m, in_pilot, valid_point
from .providers import (MAX_AGE, MIN_STATIONS, UNIT, distinct_monitor_locations, iso,
                        pm25_unit, utc, valid_hourly_coverage, valid_pm25)
from .temporal import hour_bracket, linear_value, recorded_hours, regional_ratio


IDW_POWER = 2.0
NEIGHBOR_COUNT = 5
SEARCH_RADIUS_M = MONITOR_BUFFER_M
ADEQUATE_NEAREST_M = 3_000.0
DISTANCE_FLOOR_M = 1.0


class Estimate(TypedDict):
    pm25_ug_m3: float | None
    nearest_station_m: float | None
    station_count: int
    quality: Literal["adequate", "limited", "unavailable"]
    notes: list[str]


def unavailable(note: str, nearest: float | None = None, count: int = 0) -> Estimate:
    return {"pm25_ug_m3": None, "nearest_station_m": nearest, "station_count": count,
            "quality": "unavailable", "notes": [note]}


def surrounded(lon: float, lat: float, stations: Sequence[dict[str, Any]]) -> bool:
    """Check whether nearby stations surround a point in the local tangent plane.

    If all stations lie in the same open half-plane through the query point,
    the query is outside their convex hull. This check is local to the Delhi
    pilot and flags spatial extrapolation without adding a geometry dependency.
    """
    longitude_scale = math.cos(math.radians(lat))
    angles = sorted(math.atan2(station["lat"] - lat,
                               (station["lon"] - lon) * longitude_scale)
                    for station in stations)
    gaps = [right - left for left, right in zip(angles, angles[1:])]
    gaps.append(angles[0] + 2 * math.pi - angles[-1])
    return max(gaps) <= math.pi + 1e-12


def aligned_candidates(
    lon: float,
    lat: float,
    stations: Sequence[dict[str, Any]],
    reference: datetime,
) -> list[tuple[float, dict[str, Any]]]:
    """Return distinct valid observations ordered by distance and station ID."""
    eligible = []
    for station in stations:
        station_id = station.get("station_id")
        if (not isinstance(station_id, str) or not station_id
                or not valid_point(station.get("lon"), station.get("lat"))
                or not valid_pm25(station.get("pm25_ug_m3"))
                or not valid_hourly_coverage(station.get("coverage_pct", 100))
                or not pm25_unit(station.get("unit", UNIT))):
            continue
        try:
            observed = utc(station["observed_at_utc"])
        except (KeyError, TypeError, ValueError, AttributeError):
            continue
        if observed != reference:
            continue
        eligible.append(station)
    candidates = [(haversine_m(lon, lat, station["lon"], station["lat"]), station)
                  for station in distinct_monitor_locations(eligible)]
    return sorted(candidates, key=lambda item: (item[0], item[1]["station_id"]))


def interpolate_background(
    lon: float,
    lat: float,
    stations: Sequence[dict[str, Any]],
    at_utc: str,
    *,
    power: float = IDW_POWER,
    max_neighbors: int = NEIGHBOR_COUNT,
    radius_m: float = SEARCH_RADIUS_M,
) -> Estimate:
    """Estimate one aligned hourly field, reusable for held-out station validation."""
    if not valid_point(lon, lat):
        return unavailable("Invalid longitude/latitude.")
    if not math.isfinite(power) or power <= 0 or not math.isfinite(radius_m) or radius_m <= 0:
        raise ValueError("IDW power and search radius must be positive and finite")
    if type(max_neighbors) is not int or max_neighbors < 2:
        raise ValueError("IDW neighbor count must be an integer of at least two")
    try:
        reference = utc(at_utc)
    except (TypeError, ValueError, AttributeError):
        return unavailable("Invalid reference timestamp.")

    candidates = aligned_candidates(lon, lat, stations, reference)
    if not candidates:
        return unavailable("No valid station observations at the reference hour.")
    nearest = candidates[0][0]
    neighbors = [item for item in candidates if item[0] <= radius_m][:max_neighbors]
    if not neighbors:
        return unavailable("No aligned station within the search radius.", nearest)

    # At the query location, return the selected site's observation directly.
    notes: list[str] = []
    if len(neighbors) < MIN_STATIONS:
        notes.append("Fewer than three nearby aligned stations.")
    if nearest > ADEQUATE_NEAREST_M:
        notes.append("Nearest station is more than 3 km away.")
    if nearest <= 1e-6:
        notes.append("Reference-hour station observation at the query location.")
        return {"pm25_ug_m3": neighbors[0][1]["pm25_ug_m3"],
                "nearest_station_m": nearest, "station_count": 1,
                "quality": "limited" if len(neighbors) < MIN_STATIONS else "adequate", "notes": notes}
    if len(neighbors) < 2:
        return unavailable("Only one aligned station within the search radius.", nearest, len(neighbors))

    if not surrounded(lon, lat, [station for _, station in neighbors]):
        notes.append("Query point is outside the surrounding station pattern; spatial extrapolation.")

    # Rescale by the closest distance. The normalized weights are unchanged,
    # and distances near zero or large distances cannot cause huge weights.
    scale = max(nearest, DISTANCE_FLOOR_M)
    weights = [(scale / max(distance, DISTANCE_FLOOR_M)) ** power for distance, _ in neighbors]
    total = math.fsum(weights)
    concentration = math.fsum(weight * station["pm25_ug_m3"]
                              for weight, (_, station) in zip(weights, neighbors)) / total
    return {"pm25_ug_m3": concentration, "nearest_station_m": nearest, "station_count": len(neighbors),
            "quality": "limited" if notes else "adequate", "notes": notes}


def estimate_recorded_field(
    lon: float, lat: float, reference: datetime, fetched: datetime, series: Sequence[dict[str, Any]]
) -> Estimate:
    """Interpolate consecutive measured fields using a common station cohort."""
    hours = recorded_hours(series)
    bracket = hour_bracket(sorted(hours), reference)
    if bracket is None:
        return unavailable("Recorded station fields do not cover the requested time.")
    left, right = bracket
    if right > fetched:
        return unavailable("Recorded observation time is later than dataset retrieval.")

    left_rows, right_rows = hours[left], hours[right]
    if left == right:
        return interpolate_background(lon, lat, list(left_rows.values()), iso(left))

    common = sorted(station_id for station_id in left_rows.keys() & right_rows.keys()
                    if (left_rows[station_id].get("lon"), left_rows[station_id].get("lat"))
                    == (right_rows[station_id].get("lon"), right_rows[station_id].get("lat")))
    if not common:
        return unavailable("No matching stations in the two recorded hourly fields.")
    earlier = interpolate_background(lon, lat, [left_rows[key] for key in common], iso(left))
    later = interpolate_background(lon, lat, [right_rows[key] for key in common], iso(right))
    nearest_distances = [result["nearest_station_m"] for result in (earlier, later)
                         if result["nearest_station_m"] is not None]
    nearest = max(nearest_distances) if nearest_distances else None
    count = min(earlier["station_count"], later["station_count"])
    if earlier["pm25_ug_m3"] is None or later["pm25_ug_m3"] is None:
        result = unavailable("Insufficient spatial coverage in the recorded hourly pair.", nearest, count)
        result["notes"].extend(dict.fromkeys(earlier["notes"] + later["notes"]))
        return result

    concentration = linear_value(earlier["pm25_ug_m3"], later["pm25_ug_m3"], left, right, reference)
    notes = list(dict.fromkeys(earlier["notes"] + later["notes"]))
    notes.append("Linear interpolation between consecutive recorded hourly station fields.")
    missing = len(common) < len(left_rows) or len(common) < len(right_rows)
    if missing:
        notes.append("Unmatched stations were excluded from both hourly fields.")
    quality: Literal["adequate", "limited"] = (
        "limited" if missing or "limited" in (earlier["quality"], later["quality"]) else "adequate"
    )
    return {"pm25_ug_m3": concentration, "nearest_station_m": nearest, "station_count": count,
            "quality": quality, "notes": notes}


def estimate_pm25(
    lon: float, lat: float, at_utc: str, road_class: str, snapshot: dict[str, Any]
) -> Estimate:
    """Shared estimation interface for regional forecasts and recorded measurements.

    Live snapshot expiry is enforced by M3's cache. The observation age checked
    here is relative to the snapshot's retrieval time, allowing deterministic
    evaluation of saved snapshots. Road factors are one in this baseline.
    """
    if not valid_point(lon, lat):
        return unavailable("Invalid longitude/latitude.")
    if not in_pilot(lon, lat):
        return unavailable("Query point is outside the pilot area.")
    try:
        anchor = utc(snapshot["anchor_utc"])
        fetched = utc(snapshot["fetched_at_utc"])
        reference = utc(at_utc)
    except (KeyError, TypeError, ValueError, AttributeError):
        return unavailable("Missing or invalid snapshot timestamps.")
    if fetched < anchor:
        return unavailable("Snapshot retrieval precedes its reference hour.")
    mode = snapshot.get("data_mode")
    if mode == "recorded" and "station_series" in snapshot:
        # Historical observations can be retrieved long after their valid time.
        series = snapshot["station_series"]
        if not isinstance(series, list):
            return unavailable("Invalid recorded station series.")
        return estimate_recorded_field(lon, lat, reference, fetched, series)
    if mode != "recorded" and fetched - anchor > MAX_AGE:
        return unavailable("Snapshot reference observations exceed the freshness threshold.")
    if reference < anchor:
        return unavailable("Requested time is earlier than the station reference hour.")
    result = interpolate_background(lon, lat, snapshot.get("stations") or [], iso(anchor))
    if reference == anchor or result["pm25_ug_m3"] is None:
        return result

    ratio = regional_ratio(snapshot.get("hourly_curve") or [], anchor, reference)
    if ratio is None:
        failure = unavailable("Regional hourly curve is missing, discontinuous or has a zero reference value.",
                              result["nearest_station_m"], result["station_count"])
        failure["notes"].extend(result["notes"])
        return failure
    concentration = result["pm25_ug_m3"] * ratio
    if not valid_pm25(concentration):
        return unavailable("Invalid time-adjusted PM2.5 estimate.", result["nearest_station_m"], result["station_count"])
    if mode == "recorded":
        note = "Recorded snapshot's regional hourly curve used to adjust the reference field."
    elif mode == "synthetic":
        note = "Synthetic hourly curve used to adjust the reference field."
    else:
        note = "CAMS regional hourly forecast ratio applied to the reference field."
    result["pm25_ug_m3"] = concentration
    result["notes"].append(note)
    return result
