"""Deterministic fastest and lowest-estimated-dose candidate ranking."""

from __future__ import annotations

import math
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
