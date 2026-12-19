"""Normalize route geometry into validated, time-ordered exposure segments."""

from __future__ import annotations

import hashlib
import json
import math
import os
from typing import Any, Sequence

EARTH_RADIUS_M = 6_371_000.0
MAX_SEGMENT_LENGTH_M = 100.0
MAX_ROUTE_DISTANCE_M = 10_000.0
ROUTE_TOTAL_TOLERANCE = 0.01
DEFAULT_RUN_SPEED_KMH = 8.0
DEFAULT_DEDUP_OVERLAP_THRESHOLD = 0.90
DEFAULT_DEDUP_DISTANCE_M = 25.0

ROAD_CLASSES = ("major", "road", "street", "path", "unknown")

# OpenRouteService extra_info=waytype numeric codes mapped to Smogless road classes.
# Verified against GIScience/openrouteservice docs:
#   0 unknown, 1 state road (motorway/trunk/primary), 2 road (secondary/tertiary/unclassified),
#   3 street (residential/service/living_street), 4 path, 5 track, 6 cycleway,
#   7 footway/pedestrian, 8 steps, 9 ferry, 10 construction.
# Unknown or unmapped classes always fall back to "unknown" (exposure factor = 1).
WAYTYPE_TO_ROAD_CLASS: dict[int, str] = {
    1: "major",
    2: "road",
    3: "street",
    4: "path",
    6: "path",
    7: "path",
}


def is_finite_number(value: Any) -> bool:
    return type(value) in (int, float) and math.isfinite(value)


def is_positive_number(value: Any) -> bool:
    return is_finite_number(value) and value > 0


def valid_point(lon: Any, lat: Any) -> bool:
    return (
        is_finite_number(lon)
        and is_finite_number(lat)
        and -180.0 <= lon <= 180.0
        and -90.0 <= lat <= 90.0
    )


def haversine_m(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    """Great-circle distance between two WGS84 [lon, lat] points in metres."""
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    chord = (
        math.sin(dphi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    )
    return 2.0 * EARTH_RADIUS_M * math.asin(math.sqrt(min(1.0, max(0.0, chord))))


def normalize_coordinates(coordinates: Sequence[Sequence[Any]]) -> list[list[float]]:
    """Validate and coerce GeoJSON coordinates to 2D WGS84 [lon, lat] floats."""
    if not isinstance(coordinates, (list, tuple)) or len(coordinates) < 2:
        raise ValueError("Route geometry must contain at least two coordinates.")
    cleaned: list[list[float]] = []
    for coord in coordinates:
        if not isinstance(coord, (list, tuple)) or len(coord) < 2:
            raise ValueError("Each coordinate must contain [lon, lat].")
        lon, lat = coord[0], coord[1]
        if not valid_point(lon, lat):
            raise ValueError(f"Invalid WGS84 coordinate: {coord!r}")
        cleaned.append([float(lon), float(lat)])
    return cleaned


def configured_run_speed_kmh(override: float | None = None) -> float:
    """Return illustrative running pace in km/h (configurable via RUN_SPEED_KMH)."""
    if override is not None:
        if not is_positive_number(override):
            raise ValueError("run_speed_kmh must be a positive finite number.")
        return float(override)
    raw = os.environ.get("RUN_SPEED_KMH", "").strip()
    if not raw:
        return DEFAULT_RUN_SPEED_KMH
    try:
        value = float(raw)
    except ValueError as exc:
        raise ValueError(f"Invalid RUN_SPEED_KMH value: {raw!r}") from exc
    if not is_positive_number(value):
        raise ValueError("RUN_SPEED_KMH must be a positive finite number.")
    return value


def stable_route_id(coordinates: Sequence[Sequence[float]], profile: str) -> str:
    """Derive a deterministic route_id from profile and normalized geometry."""
    if not isinstance(profile, str) or not profile.strip():
        raise ValueError("Route profile must be a non-empty string.")
    rounded = [[round(float(lon), 6), round(float(lat), 6)] for lon, lat in coordinates]
    payload = json.dumps({"profile": profile.strip(), "coordinates": rounded}, separators=(",", ":"))
    digest = hashlib.sha256(payload.encode("utf-8")).hexdigest()[:12]
    return f"r-{digest}"


def map_waytype_code(code: Any) -> str:
    if type(code) is int:
        return WAYTYPE_TO_ROAD_CLASS.get(code, "unknown")
    return "unknown"


def map_waytype_values(num_edges: int, waytype_values: Sequence[Sequence[Any]] | None) -> list[str]:
    """Map ORS [start_idx, end_idx, waytype_code] ranges onto original vertex edges.

    Edge i connects original coordinate i to original coordinate i + 1, so range
    [start_idx, end_idx, code] covers edges start_idx .. end_idx - 1.
    Apply this before subdividing or removing zero-length edges so indices stay aligned.

    If the returned ranges do not cover [0, num_edges] completely (for example, when
    ORS returns a mismatched/truncated waytype array for an alternative route), fall back
    to "unknown" for the whole route rather than assigning misaligned classes.
    """
    classes = ["unknown"] * num_edges
    if not waytype_values:
        return classes
    covered = [False] * num_edges
    for entry in waytype_values:
        if not isinstance(entry, (list, tuple)) or len(entry) != 3:
            return ["unknown"] * num_edges
        start_idx, end_idx, code = entry
        if type(start_idx) is not int or type(end_idx) is not int:
            return ["unknown"] * num_edges
        if start_idx < 0 or end_idx <= start_idx or end_idx > num_edges:
            return ["unknown"] * num_edges
        road_class = map_waytype_code(code)
        for edge_idx in range(start_idx, end_idx):
            classes[edge_idx] = road_class
            covered[edge_idx] = True
    if not all(covered):
        return ["unknown"] * num_edges
    return classes


def _extract_steps(raw_segments: Sequence[dict[str, Any]] | None) -> list[dict[str, Any]]:
    steps: list[dict[str, Any]] = []
    if not raw_segments or not isinstance(raw_segments, (list, tuple)):
        return steps
    for seg in raw_segments:
        if not isinstance(seg, dict):
            continue
        seg_steps = seg.get("steps")
        if isinstance(seg_steps, (list, tuple)):
            for step in seg_steps:
                if isinstance(step, dict):
                    steps.append(step)
    return steps


def allocate_edge_durations(
    edge_lengths_m: Sequence[float],
    target_duration_s: float,
    raw_segments: Sequence[dict[str, Any]] | None = None,
) -> tuple[list[float], str]:
    """Allocate provider durations across original edges, reconciled to target_duration_s.

    Returns (edge_durations_s, method) where method is "provider_steps" or "proportional_length".
    Non-positive edges are kept at 0.0 here and dropped after index-aligned mapping.
    """
    num_edges = len(edge_lengths_m)
    total_length = math.fsum(edge_lengths_m)
    if total_length <= 0:
        raise ValueError("Route geometry has zero total length.")
    if not is_positive_number(target_duration_s):
        raise ValueError("target_duration_s must be positive and finite.")

    positive_edges = [length > 0 for length in edge_lengths_m]
    steps = _extract_steps(raw_segments)
    durations = [0.0] * num_edges
    covered = [False] * num_edges
    used_steps = False

    if steps:
        for step in steps:
            way_points = step.get("way_points")
            step_dur = step.get("duration")
            if (
                not isinstance(way_points, (list, tuple))
                or len(way_points) != 2
                or type(way_points[0]) is not int
                or type(way_points[1]) is not int
                or not is_finite_number(step_dur)
                or step_dur < 0
            ):
                used_steps = False
                break
            start_idx, end_idx = way_points
            if start_idx < 0 or end_idx < start_idx or end_idx > num_edges:
                used_steps = False
                break
            if end_idx == start_idx:
                # Zero-edge arrival/instruction marker.
                continue
            span_edges = [i for i in range(start_idx, end_idx) if positive_edges[i]]
            span_length = math.fsum(edge_lengths_m[i] for i in span_edges)
            if span_edges and span_length > 0 and step_dur > 0:
                for i in span_edges:
                    durations[i] += float(step_dur) * (edge_lengths_m[i] / span_length)
                    covered[i] = True
                used_steps = True
        else:
            # Require every positive-length edge to receive a positive duration from steps.
            # Otherwise fall back cleanly to proportional-by-length so no zero-duration
            # segment artifacts appear.
            if not all(covered[i] for i in range(num_edges) if positive_edges[i]):
                used_steps = False

    if used_steps:
        step_total = math.fsum(durations)
        if step_total > 0:
            scale = float(target_duration_s) / step_total
            return [d * scale for d in durations], "provider_steps"

    # Explicit proportional-by-length fallback (also used for run-pace recomputation).
    return [
        float(target_duration_s) * (length / total_length) if length > 0 else 0.0
        for length in edge_lengths_m
    ], "proportional_length"


def _subdivide_edge(
    start_xy: Sequence[float],
    end_xy: Sequence[float],
    edge_length_m: float,
    edge_duration_s: float,
    road_class: str,
    max_segment_length_m: float,
) -> list[dict[str, Any]]:
    pieces = max(1, math.ceil(edge_length_m / max_segment_length_m))
    lon1, lat1 = start_xy[0], start_xy[1]
    dlon = end_xy[0] - lon1
    dlat = end_xy[1] - lat1
    sub_len = edge_length_m / pieces
    sub_dur = edge_duration_s / pieces
    segments: list[dict[str, Any]] = []
    for k in range(pieces):
        frac_mid = (k + 0.5) / pieces
        segments.append(
            {
                "midpoint": [lon1 + dlon * frac_mid, lat1 + dlat * frac_mid],
                "length_m": sub_len,
                "duration_s": sub_dur,
                "road_class": road_class,
            }
        )
    return segments


def build_route(
    coordinates: Sequence[Sequence[Any]],
    distance_m: float,
    duration_s: float,
    mode: str,
    profile: str,
    *,
    waytype_values: Sequence[Sequence[Any]] | None = None,
    raw_segments: Sequence[dict[str, Any]] | None = None,
    max_segment_length_m: float = MAX_SEGMENT_LENGTH_M,
    run_speed_kmh: float | None = None,
) -> dict[str, Any]:
    """Build a normalized candidate route with validated, time-ordered segments."""
    if mode not in ("walk", "run", "cycle"):
        raise ValueError(f"Unsupported mode: {mode!r}")
    if not is_positive_number(distance_m):
        raise ValueError("Route distance_m must be positive and finite.")
    if not is_positive_number(duration_s):
        raise ValueError("Route duration_s must be positive and finite.")
    if not is_positive_number(max_segment_length_m):
        raise ValueError("max_segment_length_m must be positive and finite.")

    coords = normalize_coordinates(coordinates)
    num_edges = len(coords) - 1

    # Compute Haversine edge lengths before any vertex cleanup so ORS indices align.
    raw_edge_lengths = [
        haversine_m(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1])
        for i in range(num_edges)
    ]
    haversine_total = math.fsum(raw_edge_lengths)
    if haversine_total <= 0:
        raise ValueError("Route geometry has zero length.")

    road_classes = map_waytype_values(num_edges, waytype_values)

    # Walk and cycle keep provider travel time; run uses walking geometry at an
    # explicit configurable illustrative pace while preserving the exact geometry.
    if mode == "run":
        speed_kmh = configured_run_speed_kmh(run_speed_kmh)
        target_duration_s = float(distance_m) / (speed_kmh * 1000.0 / 3600.0)
        # Keep proportional-by-length timing for constant illustrative run pace.
        edge_durations, _ = allocate_edge_durations(raw_edge_lengths, target_duration_s, None)
    else:
        target_duration_s = float(duration_s)
        edge_durations, _ = allocate_edge_durations(
            raw_edge_lengths, target_duration_s, raw_segments
        )

    # Reconcile edge lengths to the provider route total so segment sums match distance_m.
    length_scale = float(distance_m) / haversine_total
    scaled_lengths = [length * length_scale for length in raw_edge_lengths]

    segments: list[dict[str, Any]] = []
    for i in range(num_edges):
        if raw_edge_lengths[i] <= 0 or edge_durations[i] <= 0:
            continue
        segments.extend(
            _subdivide_edge(
                coords[i],
                coords[i + 1],
                scaled_lengths[i],
                edge_durations[i],
                road_classes[i],
                max_segment_length_m,
            )
        )

    if not segments:
        raise ValueError("Route produced no positive-length segments.")

    route: dict[str, Any] = {
        "route_id": stable_route_id(coords, profile),
        "distance_m": float(distance_m),
        "duration_s": target_duration_s,
        "geometry": {"type": "LineString", "coordinates": coords},
        "segments": segments,
    }
    if mode == "run":
        route["run_speed_km_h"] = speed_kmh
    validate_route(route, enforce_distance_cap=False)
    return route


def validate_route(route: dict[str, Any], *, enforce_distance_cap: bool = True) -> None:
    """Verify every invariant enforced by M1 exposure scoring and M3 API validation."""
    if not isinstance(route, dict):
        raise ValueError("Route must be a dict.")
    route_id = route.get("route_id")
    if not isinstance(route_id, str) or not route_id:
        raise ValueError("Route route_id must be a non-empty string.")
    distance_m = route.get("distance_m")
    duration_s = route.get("duration_s")
    if not is_positive_number(distance_m) or not is_positive_number(duration_s):
        raise ValueError("Route distance_m and duration_s must be positive and finite.")
    if enforce_distance_cap and distance_m > MAX_ROUTE_DISTANCE_M:
        raise ValueError(f"Route distance_m ({distance_m}) exceeds {MAX_ROUTE_DISTANCE_M} m cap.")
    if "run_speed_km_h" in route:
        speed = route["run_speed_km_h"]
        if not is_positive_number(speed) or not math.isclose(distance_m / duration_s * 3.6, speed):
            raise ValueError("Running pace must match route distance and duration.")

    geometry = route.get("geometry")
    if not isinstance(geometry, dict) or geometry.get("type") != "LineString":
        raise ValueError("Route geometry must be a GeoJSON LineString.")
    normalize_coordinates(geometry.get("coordinates"))  # type: ignore[arg-type]

    segments = route.get("segments")
    if not isinstance(segments, list) or not segments:
        raise ValueError("Route must contain a non-empty segments list.")
    for seg in segments:
        if not isinstance(seg, dict):
            raise ValueError("Each segment must be a dict.")
        midpoint = seg.get("midpoint")
        if not isinstance(midpoint, (list, tuple)) or len(midpoint) != 2 or not valid_point(*midpoint):
            raise ValueError(f"Invalid segment midpoint: {midpoint!r}")
        if seg.get("road_class") not in ROAD_CLASSES:
            raise ValueError(f"Invalid segment road_class: {seg.get('road_class')!r}")
        if not is_positive_number(seg.get("length_m")) or not is_positive_number(seg.get("duration_s")):
            raise ValueError("Segment length_m and duration_s must be positive and finite.")

    for part_key, total_key in (("length_m", "distance_m"), ("duration_s", "duration_s")):
        total_part = math.fsum(seg[part_key] for seg in segments)
        if not math.isclose(total_part, route[total_key], rel_tol=ROUTE_TOTAL_TOLERANCE):
            raise ValueError(
                f"Sum of segment {part_key} ({total_part}) does not match route {total_key} ({route[total_key]})."
            )


def _point_to_segment_distance_m(
    lon: float,
    lat: float,
    start_xy: Sequence[float],
    end_xy: Sequence[float],
) -> float:
    """Approximate planar distance in metres (accurate at city pilot scale)."""
    lat_ref = math.radians((lat + start_xy[1] + end_xy[1]) / 3.0)
    m_per_deg_lat = math.radians(1.0) * EARTH_RADIUS_M
    m_per_deg_lon = m_per_deg_lat * math.cos(lat_ref)

    ax, ay = (start_xy[0] - lon) * m_per_deg_lon, (start_xy[1] - lat) * m_per_deg_lat
    bx, by = (end_xy[0] - lon) * m_per_deg_lon, (end_xy[1] - lat) * m_per_deg_lat
    dx, dy = bx - ax, by - ay
    denom = dx * dx + dy * dy
    if denom == 0.0:
        return math.hypot(ax, ay)
    t = max(0.0, min(1.0, -(ax * dx + ay * dy) / denom))
    return math.hypot(ax + t * dx, ay + t * dy)


def _directional_overlap_ratio(
    source_route: dict[str, Any],
    target_coords: Sequence[Sequence[float]],
    tolerance_m: float,
) -> float:
    """Fraction of source route's segment length lying within tolerance_m of target_coords."""
    edges = list(zip(target_coords, target_coords[1:]))
    total_len = 0.0
    matched_len = 0.0
    for seg in source_route["segments"]:
        lon, lat = seg["midpoint"]
        seg_len = seg["length_m"]
        total_len += seg_len
        min_dist = min(_point_to_segment_distance_m(lon, lat, a, b) for a, b in edges)
        if min_dist <= tolerance_m:
            matched_len += seg_len
    return matched_len / total_len if total_len > 0 else 0.0


def deduplicate_routes(
    routes: Sequence[dict[str, Any]],
    *,
    overlap_threshold: float = DEFAULT_DEDUP_OVERLAP_THRESHOLD,
    distance_tolerance_m: float = DEFAULT_DEDUP_DISTANCE_M,
) -> list[dict[str, Any]]:
    """Drop identical or strongly overlapping candidate routes, keeping faster ones first.

    Uses symmetric length-weighted proximity overlap so a long detour is not falsely
    collapsed onto a short direct path (and vice versa).
    """
    ordered = sorted(routes, key=lambda r: (r["duration_s"], r["distance_m"], r["route_id"]))
    kept: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for candidate in ordered:
        rid = candidate["route_id"]
        if rid in seen_ids:
            continue
        cand_coords = candidate["geometry"]["coordinates"]
        is_duplicate = False
        for existing in kept:
            exist_coords = existing["geometry"]["coordinates"]
            a_in_b = _directional_overlap_ratio(candidate, exist_coords, distance_tolerance_m)
            b_in_a = _directional_overlap_ratio(existing, cand_coords, distance_tolerance_m)
            if min(a_in_b, b_in_a) >= overlap_threshold:
                is_duplicate = True
                break
        if not is_duplicate:
            kept.append(candidate)
            seen_ids.add(rid)
    return kept
