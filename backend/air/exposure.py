"""Integrate estimated inhaled PM2.5 mass along normalized route segments."""

from datetime import datetime, timedelta
import math
from typing import Any, Literal, TypedDict

from .assumptions import BREATHING_RATES_L_MIN, ROAD_FACTORS_VERSION
from .model import estimate_pm25, valid_point
from .providers import iso, utc, valid_pm25
from .temporal import covers_hourly_window, forecast_values, recorded_hours


ROAD_CLASSES = {"major", "road", "street", "path", "unknown"}
ROUTE_TOTAL_TOLERANCE = 0.01


class RouteScore(TypedDict):
    dose_ug: float | None
    mean_pm25_ug_m3: float | None
    nearest_station_m: float | None
    max_nearest_station_m: float | None
    quality: Literal["adequate", "limited", "unavailable"]
    notes: list[str]


def unavailable_score(notes: list[str], nearest: float | None = None, farthest: float | None = None) -> RouteScore:
    return {"dose_ug": None, "mean_pm25_ug_m3": None, "nearest_station_m": nearest,
            "max_nearest_station_m": farthest, "quality": "unavailable", "notes": notes}


def positive_number(value: Any) -> bool:
    return valid_pm25(value) and value > 0


def validated_segments(route: dict[str, Any]) -> list[dict[str, Any]]:
    """Enforce M2's ordered segment contract and M3's 1% totals tolerance."""
    segments = route.get("segments")
    if not isinstance(segments, list) or not segments:
        raise ValueError("Route has no time-ordered segments.")
    for segment in segments:
        if not isinstance(segment, dict):
            raise ValueError("Invalid route segment.")
        midpoint = segment.get("midpoint")
        if not isinstance(midpoint, (list, tuple)) or len(midpoint) != 2 or not valid_point(*midpoint):
            raise ValueError("Invalid segment midpoint coordinates.")
        if segment.get("road_class") not in ROAD_CLASSES:
            raise ValueError("Invalid segment road class.")
        if not positive_number(segment.get("duration_s")) or not positive_number(segment.get("length_m")):
            raise ValueError("Segment distance and duration must be positive and finite.")

    for total, part in (("distance_m", "length_m"), ("duration_s", "duration_s")):
        if not positive_number(route.get(total)) or not math.isclose(
                math.fsum(segment[part] for segment in segments), route[total], rel_tol=ROUTE_TOTAL_TOLERANCE):
            raise ValueError("Segment distances and durations must reconcile with the route totals.")
    return segments


def route_window_supported(snapshot: dict[str, Any], start: datetime, end: datetime) -> bool:
    """Require temporal coverage throughout the trip, including its final arrival."""
    try:
        if snapshot.get("data_mode") == "recorded" and "station_series" in snapshot:
            series = snapshot["station_series"]
            if not isinstance(series, list):
                return False
            fetched = utc(snapshot["fetched_at_utc"])
            times = sorted(stamp for stamp in recorded_hours(series) if stamp <= fetched)
        else:
            if start < utc(snapshot["anchor_utc"]):
                return False
            values = forecast_values(snapshot.get("hourly_curve") or [])
            if values is None:
                return False
            times = sorted(stamp for stamp, value in values.items() if valid_pm25(value))
    except (KeyError, TypeError, ValueError, AttributeError):
        return False
    return covers_hourly_window(times, start, end)


def score_route(route: dict[str, Any], departure_utc: str, mode: str, snapshot: dict[str, Any]) -> RouteScore:
    """Approximate inhaled mass (µg) with duration-weighted midpoint integration.

    A segment's arrival time is departure + elapsed duration + half its own
    duration. A missing segment estimate invalidates the total dose. The
    route-level station distances are the minimum and maximum nearest-monitor
    distances across its sampled midpoints. No provider calls are made here.
    """
    if mode not in BREATHING_RATES_L_MIN:
        return unavailable_score(["Unsupported travel mode."])
    assumptions = snapshot.get("assumptions", {})
    mode_assumptions = assumptions.get(mode, {}) if isinstance(assumptions, dict) else None
    if not isinstance(mode_assumptions, dict):
        return unavailable_score(["Invalid mode assumptions."])
    rate = mode_assumptions.get("breathing_rate_l_min", BREATHING_RATES_L_MIN[mode])
    if not positive_number(rate):
        return unavailable_score(["Invalid breathing-rate assumption."])
    if mode_assumptions.get("road_factors_version", ROAD_FACTORS_VERSION) != ROAD_FACTORS_VERSION:
        return unavailable_score(["Requested road-factor assumptions are unsupported by this baseline."])

    notes = [f"Illustrative breathing rate {rate:g} L/min.", "Road-class multipliers are 1."]
    try:
        departure = utc(departure_utc)
    except (ValueError, TypeError, AttributeError):
        return unavailable_score(notes + ["Invalid UTC departure time."])
    try:
        segments = validated_segments(route)
        duration = math.fsum(segment["duration_s"] for segment in segments)
        arrival = departure + timedelta(seconds=duration)
    except ValueError as exc:
        return unavailable_score(notes + [str(exc)])
    except (TypeError, AttributeError, OverflowError):
        return unavailable_score(notes + ["Invalid route segment or duration."])
    if not route_window_supported(snapshot, departure, arrival):
        return unavailable_score(notes + ["Hourly pollution data do not cover the complete route time window."])

    elapsed = 0.0
    concentration_seconds: list[float] = []
    distances: list[float] = []
    missing_segments = 0
    quality: Literal["adequate", "limited"] = "adequate"
    for segment in segments:
        seconds = segment["duration_s"]
        midpoint_time = iso(departure + timedelta(seconds=elapsed + seconds / 2))
        estimate = estimate_pm25(*segment["midpoint"], midpoint_time, segment["road_class"], snapshot)
        elapsed += seconds
        notes.extend(estimate["notes"])
        if valid_pm25(estimate["nearest_station_m"]):
            distances.append(estimate["nearest_station_m"])
        concentration = estimate["pm25_ug_m3"]
        if estimate["quality"] == "unavailable" or not valid_pm25(concentration):
            missing_segments += 1
            continue
        if estimate["quality"] == "limited":
            quality = "limited"
        concentration_seconds.append(concentration * seconds)

    # Both route-wide distance statistics need every midpoint's distance.
    nearest = min(distances) if len(distances) == len(segments) else None
    farthest = max(distances) if len(distances) == len(segments) else None
    notes = list(dict.fromkeys(notes))
    if missing_segments:
        notes.append(f"Pollution estimate unavailable for {missing_segments} of {len(segments)} segments.")
        return unavailable_score(notes, nearest, farthest)

    try:
        integrated = math.fsum(concentration_seconds)
        dose = integrated * rate / 60_000  # (L/min → m³/min) × (seconds → minutes)
        mean = integrated / duration
    except OverflowError:
        return unavailable_score(notes + ["Nonfinite route exposure estimate."], nearest, farthest)
    if not valid_pm25(dose) or not valid_pm25(mean):
        return unavailable_score(notes + ["Nonfinite route exposure estimate."], nearest, farthest)
    return {"dose_ug": dose, "mean_pm25_ug_m3": mean, "nearest_station_m": nearest,
            "max_nearest_station_m": farthest, "quality": quality, "notes": notes}
