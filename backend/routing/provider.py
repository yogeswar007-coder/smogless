"""OpenRouteService (api.heigit.org) adapter and reusable fixture adapter."""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Sequence
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from .segments import (
    MAX_ROUTE_DISTANCE_M,
    build_route,
    deduplicate_routes,
    is_positive_number,
    valid_point,
)

# Current HeiGIT-hosted OpenRouteService v2 endpoint (api.openrouteservice.org is deprecated).
ORS_BASE_URL = "https://api.heigit.org/openrouteservice/v2/directions"
DEFAULT_TIMEOUT_S = 15.0
MAX_CANDIDATES = 3
DEFAULT_ATTRIBUTION = "OpenRouteService / © OpenStreetMap contributors"

MODE_PROFILES: dict[str, str] = {
    "walk": "foot-walking",
    "run": "foot-walking",
    "cycle": "cycling-regular",  # Confirm live accessibility before enabling cycling in UI.
}

# ORS error codes indicating no routable path exists for the requested endpoints.
# Only these codes map to [] (HTTP 422 no_routes); auth/quota/5xx propagate to M3.
_NO_ROUTE_ORS_CODES = {2009, 2010}


def _extract_waytype_values(props: dict[str, Any]) -> list[list[Any]] | None:
    extras = props.get("extras")
    if not isinstance(extras, dict):
        return None
    # Verified live on api.heigit.org GeoJSON: key is "waytype" (singular); keep "waytypes" fallback.
    waytypes = extras.get("waytype")
    if not isinstance(waytypes, dict):
        waytypes = extras.get("waytypes")
    if not isinstance(waytypes, dict):
        return None
    values = waytypes.get("values")
    return values if isinstance(values, list) else None


def parse_ors_geojson(
    payload: dict[str, Any],
    mode: str,
    profile: str,
    *,
    run_speed_kmh: float | None = None,
    enforce_distance_cap: bool = True,
) -> list[dict[str, Any]]:
    """Parse an ORS GeoJSON FeatureCollection into up to 3 normalized candidate routes."""
    if not isinstance(payload, dict):
        raise ValueError("ORS response must be a JSON object.")
    features = payload.get("features")
    if not isinstance(features, list):
        raise ValueError("ORS GeoJSON response is missing a features list.")
    if not features:
        return []

    routes: list[dict[str, Any]] = []
    for feature in features:
        if not isinstance(feature, dict):
            continue
        geometry = feature.get("geometry")
        props = feature.get("properties")
        if not isinstance(geometry, dict) or geometry.get("type") != "LineString":
            raise ValueError("ORS feature geometry must be a GeoJSON LineString.")
        if not isinstance(props, dict):
            raise ValueError("ORS feature is missing properties.")
        summary = props.get("summary")
        if not isinstance(summary, dict):
            raise ValueError("ORS feature is missing properties.summary.")

        distance_m = summary.get("distance")
        duration_s = summary.get("duration")
        if not is_positive_number(distance_m) or not is_positive_number(duration_s):
            raise ValueError("ORS feature summary must contain positive distance and duration.")

        raw_segments = props.get("segments") if isinstance(props.get("segments"), list) else None
        waytype_values = _extract_waytype_values(props)
        route = build_route(
            geometry.get("coordinates"),  # type: ignore[arg-type]
            float(distance_m),
            float(duration_s),
            mode,
            profile,
            waytype_values=waytype_values,
            raw_segments=raw_segments,
            run_speed_kmh=run_speed_kmh,
        )
        routes.append(route)

    if not routes:
        return []

    routes = deduplicate_routes(routes)

    # Drop oversized detour alternatives only when at least one route meets the 10 km cap;
    # otherwise retain the shortest route so M3 surfaces a truthful 422 "distance" error.
    if enforce_distance_cap:
        within_cap = [r for r in routes if r["distance_m"] <= MAX_ROUTE_DISTANCE_M]
        if within_cap:
            routes = within_cap

    return routes[:MAX_CANDIDATES]


def _is_no_route_http_error(exc: HTTPError) -> bool:
    if exc.code not in (400, 404):
        return False
    try:
        raw = exc.read()
        body = json.loads(raw.decode("utf-8"))
    except Exception:
        return False
    error = body.get("error") if isinstance(body, dict) else None
    code = error.get("code") if isinstance(error, dict) else None
    return type(code) is int and code in _NO_ROUTE_ORS_CODES


def fetch_ors_payload(
    start: Sequence[float],
    end: Sequence[float],
    profile: str,
    *,
    api_key: str | None = None,
    base_url: str | None = None,
    timeout_s: float = DEFAULT_TIMEOUT_S,
    alternative_routes: bool = True,
) -> dict[str, Any]:
    """Call OpenRouteService v2 GeoJSON directions endpoint.

    Network errors, timeouts, and non-no-route HTTP errors (including 429) propagate
    directly so M3's adapters.provider() retry/error boundary handles them consistently.
    """
    if not isinstance(start, (list, tuple)) or len(start) != 2 or not valid_point(*start):
        raise ValueError(f"Invalid start coordinate: {start!r}")
    if not isinstance(end, (list, tuple)) or len(end) != 2 or not valid_point(*end):
        raise ValueError(f"Invalid end coordinate: {end!r}")
    if list(start) == list(end):
        raise ValueError("Start and end coordinates must be distinct.")

    key = (api_key if api_key is not None else os.environ.get("ORS_API_KEY", "")).strip()
    if not key:
        raise RuntimeError("ORS_API_KEY environment variable is not set.")

    endpoint_base = (base_url or os.environ.get("ORS_BASE_URL") or ORS_BASE_URL).rstrip("/")
    url = f"{endpoint_base}/{profile}/geojson"

    body: dict[str, Any] = {
        "coordinates": [[float(start[0]), float(start[1])], [float(end[0]), float(end[1])]],
        "extra_info": ["waytype"],
    }
    if alternative_routes:
        body["alternative_routes"] = {
            "target_count": MAX_CANDIDATES,
            "weight_factor": 2,
            "share_factor": 0.6,
        }

    request = Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Authorization": key,
            "Content-Type": "application/json; charset=utf-8",
            "Accept": "application/geo+json, application/json",
        },
        method="POST",
    )
    with urlopen(request, timeout=timeout_s) as response:
        return json.loads(response.read().decode("utf-8"))


def get_candidate_routes(start: Sequence[float], end: Sequence[float], mode: str) -> list[dict[str, Any]]:
    """Fetch and normalize 1–3 mode-appropriate candidate routes from OpenRouteService.

    Returns [] when ORS explicitly reports no routable path. Never falls back silently
    to fixture or synthetic data.
    """
    if mode not in MODE_PROFILES:
        raise ValueError(f"Unsupported routing mode: {mode!r}")
    profile = MODE_PROFILES[mode]
    try:
        payload = fetch_ors_payload(start, end, profile)
    except HTTPError as exc:
        if _is_no_route_http_error(exc):
            return []
        raise
    return parse_ors_geojson(payload, mode, profile)


def build_route_provenance(
    profile: str,
    *,
    retrieved_at_utc: str | None = None,
    attribution: str = DEFAULT_ATTRIBUTION,
    source: str = "OpenRouteService",
) -> dict[str, str]:
    """Build public, credential-free route provenance metadata for replays/docs."""
    stamp = retrieved_at_utc or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    return {
        "provider": source,
        "profile": profile,
        "attribution": attribution,
        "retrieved_at_utc": stamp,
    }


class FixtureRouteProvider:
    """Explicit offline adapter over saved ORS GeoJSON fixtures (never used as live fallback).

    Fixture JSON may be either:
    - a wrapped object with {"provider", "profile", "retrieved_at_utc", "attribution", "response": <GeoJSON>}
    - a raw ORS GeoJSON FeatureCollection dict
    """

    def __init__(self, fixture_path: str | Path, *, profile: str | None = None) -> None:
        self.fixture_path = Path(fixture_path)
        raw = json.loads(self.fixture_path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            raise ValueError("Fixture JSON must be an object.")
        if isinstance(raw.get("response"), dict):
            self.metadata = {
                "provider": raw.get("provider", "OpenRouteService"),
                "profile": profile or raw.get("profile", "foot-walking"),
                "retrieved_at_utc": raw.get("retrieved_at_utc"),
                "attribution": raw.get("attribution", DEFAULT_ATTRIBUTION),
                "source": raw.get("source", "fixture"),
            }
            self.payload = raw["response"]
        else:
            self.metadata = {
                "provider": "OpenRouteService",
                "profile": profile or "foot-walking",
                "retrieved_at_utc": None,
                "attribution": DEFAULT_ATTRIBUTION,
                "source": "fixture",
            }
            self.payload = raw

    def get_candidate_routes(
        self,
        start: Sequence[float],
        end: Sequence[float],
        mode: str,
        *,
        run_speed_kmh: float | None = None,
    ) -> list[dict[str, Any]]:
        if mode not in MODE_PROFILES:
            raise ValueError(f"Unsupported routing mode: {mode!r}")
        if not valid_point(*start) or not valid_point(*end):
            raise ValueError("Invalid start or end coordinates.")
        profile = str(self.metadata["profile"])
        return parse_ors_geojson(self.payload, mode, profile, run_speed_kmh=run_speed_kmh)
