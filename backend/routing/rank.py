"""Deterministic fastest and lowest-estimated-dose candidate ranking."""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Any, Sequence


def _is_valid_nonnegative(value: Any) -> bool:
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def _index_routes(routes: Sequence[dict[str, Any]]) -> dict[str, float]:
    if not routes:
        raise ValueError("Cannot rank an empty candidate list.")
    durations: dict[str, float] = {}
    for route in routes:
        route_id = route.get("route_id")
        duration_s = route.get("duration_s")
        if not isinstance(route_id, str) or not route_id:
            raise ValueError("Each route must have a non-empty string route_id.")
        if route_id in durations:
            raise ValueError(f"Duplicate route_id in candidates: {route_id!r}")
        if not _is_valid_nonnegative(duration_s) or duration_s <= 0:
            raise ValueError(f"Route {route_id!r} must have a positive finite duration_s.")
        durations[route_id] = float(duration_s)
    return durations


def _index_valid_doses(
    durations: dict[str, float],
    scores: Sequence[dict[str, Any]],
) -> dict[str, float]:
    doses: dict[str, float] = {}
    for score in scores:
        if not isinstance(score, dict):
            raise ValueError("Each score entry must be a dict.")
        route_id = score.get("route_id")
        if route_id not in durations:
            continue
        if route_id in doses:
            raise ValueError(f"Duplicate score entry for route_id: {route_id!r}")
        dose = score.get("dose_ug")
        if dose is None or score.get("quality") == "unavailable":
            continue
        if not _is_valid_nonnegative(dose):
            raise ValueError(f"Invalid dose_ug for route {route_id!r}: {dose!r}")
        doses[route_id] = float(dose)
    return doses


def rank_candidates(
    routes: Sequence[dict[str, Any]],
    scores: Sequence[dict[str, Any]],
) -> dict[str, str | None]:
    """Return deterministic fastest_route_id and lowest_dose_route_id.

    Tie-breaks:
    - fastest_route_id: (duration_s, route_id)
    - lowest_dose_route_id: (dose_ug, duration_s, route_id), or None when no valid doses exist.

    Missing/unavailable doses are never treated as zero.
    """
    durations = _index_routes(routes)
    valid_doses = _index_valid_doses(durations, scores)

    fastest_id = min(durations, key=lambda rid: (durations[rid], rid))
    lowest_dose_id = (
        min(valid_doses, key=lambda rid: (valid_doses[rid], durations[rid], rid))
        if valid_doses
        else None
    )
    return {
        "fastest_route_id": fastest_id,
        "lowest_dose_route_id": lowest_dose_id,
    }


def summarize_comparison(
    routes: Sequence[dict[str, Any]],
    scores: Sequence[dict[str, Any]],
    *,
    similar_threshold_pct: float = 0.0,
) -> dict[str, Any]:
    """Compute ranking plus detour_s, reduction_pct, incomplete, and optional similarity flag.

    Percent reduction is omitted (None) when fewer than two routes have valid doses,
    when the fastest route's dose is unavailable, or when the fastest route's dose is zero.
    """
    durations = _index_routes(routes)
    valid_doses = _index_valid_doses(durations, scores)
    ranking = rank_candidates(routes, scores)
    fast = ranking["fastest_route_id"]
    low = ranking["lowest_dose_route_id"]

    detour_s: float | None = None
    reduction_pct: float | None = None
    similar = False
    if fast is not None and low is not None and len(valid_doses) >= 2 and fast in valid_doses:
        detour_s = durations[low] - durations[fast]
        fastest_dose = valid_doses[fast]
        if fastest_dose > 0:
            raw_reduction = 100.0 * (fastest_dose - valid_doses[low]) / fastest_dose
            reduction_pct = round(raw_reduction, 2)
            if similar_threshold_pct > 0 and abs(raw_reduction) < similar_threshold_pct:
                similar = True

    return {
        "fastest_route_id": fast,
        "lowest_dose_route_id": low,
        "detour_s": detour_s,
        "reduction_pct": reduction_pct,
        "incomplete": len(valid_doses) < len(routes),
        "similar": similar,
    }


def _parse_aware_utc(value: str | datetime, field_name: str) -> datetime:
    if isinstance(value, datetime):
        dt = value
    elif isinstance(value, str) and value.strip():
        try:
            dt = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError as exc:
            raise ValueError(f"Invalid ISO-8601 timestamp for {field_name}: {value!r}") from exc
    else:
        raise ValueError(f"{field_name} must be a timezone-aware datetime or ISO-8601 string.")
    if dt.tzinfo is None or dt.utcoffset() is None:
        raise ValueError(f"{field_name} must include a timezone offset.")
    return dt.astimezone(timezone.utc)


def _format_utc(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def recommend_by_arrival_deadline(
    routes: Sequence[dict[str, Any]],
    options: Sequence[dict[str, Any]],
    arrival_deadline_utc: str | datetime,
    *,
    similar_threshold_pct: float = 2.0,
) -> dict[str, Any]:
    """Recommend the feasible (route, departure) pair with lowest estimated dose.

    Evaluates every route in every option directly against arrival_deadline_utc so a
    slower lowest-dose route that misses the deadline never hides a faster feasible
    alternative in the same departure slot. Missing/unavailable doses are ignored.

    Tie-breaks:
    - recommended: (dose_ug, duration_s, -departure_timestamp, route_id)
    - latest_feasible: (-departure_timestamp, duration_s, route_id)
    """
    if not _is_valid_nonnegative(similar_threshold_pct):
        raise ValueError("similar_threshold_pct must be a non-negative finite number.")
    durations = _index_routes(routes)
    deadline_dt = _parse_aware_utc(arrival_deadline_utc, "arrival_deadline_utc")

    feasible_count = 0
    scored_feasible: list[tuple[dict[str, Any], float]] = []
    for option in options:
        if not isinstance(option, dict):
            raise ValueError("Each option entry must be a dict.")
        departure_dt = _parse_aware_utc(option.get("departure_utc"), "departure_utc")
        departure_ts = departure_dt.timestamp()
        valid_doses = _index_valid_doses(durations, option.get("scores", []))
        for route_id, duration_s in durations.items():
            arrival_dt = departure_dt + timedelta(seconds=duration_s)
            if arrival_dt > deadline_dt:
                continue
            feasible_count += 1
            if route_id not in valid_doses:
                continue
            entry = {
                "route_id": route_id,
                "departure_utc": _format_utc(departure_dt),
                "arrival_utc": _format_utc(arrival_dt),
                "duration_s": duration_s,
                "dose_ug": valid_doses[route_id],
                "slack_s": round((deadline_dt - arrival_dt).total_seconds(), 3),
            }
            scored_feasible.append((entry, departure_ts))

    if not scored_feasible:
        return {
            "arrival_deadline_utc": _format_utc(deadline_dt),
            "feasible_count": feasible_count,
            "scored_feasible_count": 0,
            "recommended": None,
            "latest_feasible": None,
            "reduction_vs_latest_pct": None,
            "similar_to_latest": False,
            "reason": "no_feasible_scores" if feasible_count > 0 else "no_feasible_departure",
        }

    recommended, _ = min(
        scored_feasible,
        key=lambda item: (item[0]["dose_ug"], item[0]["duration_s"], -item[1], item[0]["route_id"]),
    )
    latest_feasible, _ = min(
        scored_feasible,
        key=lambda item: (-item[1], item[0]["duration_s"], item[0]["route_id"]),
    )

    reduction_pct: float | None = None
    similar = False
    latest_dose = latest_feasible["dose_ug"]
    if latest_dose > 0:
        raw_reduction = 100.0 * (latest_dose - recommended["dose_ug"]) / latest_dose
        reduction_pct = round(raw_reduction, 2)
        if similar_threshold_pct > 0 and abs(raw_reduction) < similar_threshold_pct:
            similar = True

    return {
        "arrival_deadline_utc": _format_utc(deadline_dt),
        "feasible_count": feasible_count,
        "scored_feasible_count": len(scored_feasible),
        "recommended": recommended,
        "latest_feasible": latest_feasible,
        "reduction_vs_latest_pct": reduction_pct,
        "similar_to_latest": similar,
        "reason": None,
    }


def arrival_deadline_plans(routes: Sequence[dict[str, Any]],
                           options: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    """Precompute quarter-hour deadline choices over the scored departure window."""
    if not options:
        return []
    durations = _index_routes(routes)
    if not durations:
        return []
    departures = [_parse_aware_utc(option["departure_utc"], "departure_utc") for option in options]
    first, last = min(departures), max(departures)
    step = timedelta(minutes=15)
    final_arrival = last + timedelta(seconds=max(durations.values()))
    count = math.ceil((final_arrival - first) / step)
    return [recommend_by_arrival_deadline(routes, options, first + i * step) for i in range(1 + count)]


def recommend_best_departure(
    routes: Sequence[dict[str, Any]],
    options: Sequence[dict[str, Any]],
    *,
    similar_threshold_pct: float = 2.0,
) -> dict[str, Any]:
    """Select the globally lowest-estimated-dose (route, departure) pair across all options.

    Used for Mystery Run and loop departure optimization. Missing/unavailable doses are
    never treated as zero.

    Tie-breaks:
    - recommended: (dose_ug, duration_s, departure_timestamp, route_id)
    - earliest_best: lowest valid dose in the earliest departure slot
    """
    if not _is_valid_nonnegative(similar_threshold_pct):
        raise ValueError("similar_threshold_pct must be a non-negative finite number.")
    durations = _index_routes(routes)
    route_distances = {
        r["route_id"]: float(r["distance_m"])
        for r in routes
        if _is_valid_nonnegative(r.get("distance_m"))
    }

    scored: list[tuple[dict[str, Any], float]] = []
    for option in options:
        if not isinstance(option, dict):
            raise ValueError("Each option entry must be a dict.")
        departure_dt = _parse_aware_utc(option.get("departure_utc"), "departure_utc")
        departure_ts = departure_dt.timestamp()
        scores = option.get("scores", [])
        valid_doses = _index_valid_doses(durations, scores)
        means = {
            s["route_id"]: float(s["mean_pm25_ug_m3"])
            for s in scores
            if isinstance(s, dict) and s.get("route_id") in valid_doses and _is_valid_nonnegative(s.get("mean_pm25_ug_m3"))
        }
        for route_id, duration_s in durations.items():
            if route_id not in valid_doses:
                continue
            arrival_dt = departure_dt + timedelta(seconds=duration_s)
            entry = {
                "route_id": route_id,
                "departure_utc": _format_utc(departure_dt),
                "arrival_utc": _format_utc(arrival_dt),
                "distance_m": route_distances.get(route_id),
                "duration_s": duration_s,
                "dose_ug": valid_doses[route_id],
                "mean_pm25_ug_m3": means.get(route_id),
            }
            scored.append((entry, departure_ts))

    if not scored:
        return {
            "recommended": None,
            "earliest_best": None,
            "reduction_vs_earliest_pct": None,
            "similar_to_earliest": False,
            "reason": "no_scores",
        }

    recommended, _ = min(
        scored,
        key=lambda item: (item[0]["dose_ug"], item[0]["duration_s"], item[1], item[0]["route_id"]),
    )

    earliest_ts = min(
        _parse_aware_utc(opt["departure_utc"], "departure_utc").timestamp()
        for opt in options
        if isinstance(opt, dict) and opt.get("departure_utc")
    )
    earliest_scored = [item for item in scored if item[1] == earliest_ts]
    earliest_best = (
        min(earliest_scored, key=lambda item: (item[0]["dose_ug"], item[0]["duration_s"], item[0]["route_id"]))[0]
        if earliest_scored
        else None
    )

    reduction_pct: float | None = None
    similar = False
    if earliest_best is not None and earliest_best["dose_ug"] > 0:
        raw_reduction = 100.0 * (earliest_best["dose_ug"] - recommended["dose_ug"]) / earliest_best["dose_ug"]
        reduction_pct = round(raw_reduction, 2)
        if similar_threshold_pct > 0 and abs(raw_reduction) < similar_threshold_pct:
            similar = True

    return {
        "recommended": recommended,
        "earliest_best": earliest_best,
        "reduction_vs_earliest_pct": reduction_pct,
        "similar_to_earliest": similar,
        "reason": None,
    }
