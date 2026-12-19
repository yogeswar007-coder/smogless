"""Amazon Location Service Places V2 adapter: SearchText (typed search) and ReverseGeocode (a pin's address)."""

from __future__ import annotations

import hashlib
import json
import math
import os
from threading import Lock

from .adapters import Problem

MIN_QUERY_LEN = 2
MAX_QUERY_LEN = 80
DEFAULT_MAX_RESULTS = 8
PLACES_BUFFER_DEG = 0.04  # ~4.4 km padding around the Central Delhi pilot box.
CACHE_TTL_S = 3600
_PLACE_LOCKS = [Lock() for _ in range(32)]
_TRUTHY = {"1", "true", "yes"}
_FALSY = {"0", "false", "no"}
_UNAVAILABLE_CODES = {
    "AccessDeniedException",
    "UnrecognizedClientException",
    "InvalidSignatureException",
    "ResourceNotFoundException",
}
_THROTTLED_CODES = {"ThrottlingException", "TooManyRequestsException"}


def _is_finite_number(value) -> bool:
    return type(value) in (int, float) and math.isfinite(value)


def _encode(value) -> str:
    return json.dumps(value, sort_keys=True, allow_nan=False, separators=(",", ":"))


def is_enabled() -> bool:
    """Enable on Lambda by default, or locally only when explicitly opted in."""
    raw = os.getenv("PLACES_ENABLED", "").strip().lower()
    if raw in _FALSY:
        return False
    if raw in _TRUTHY:
        return True
    return bool(os.getenv("AWS_LAMBDA_FUNCTION_NAME"))


def configured_region() -> str:
    return (
        os.getenv("PLACES_REGION")
        or os.getenv("AWS_REGION")
        or os.getenv("AWS_DEFAULT_REGION")
        or "ap-south-1"
    )


def search_bounds(bounds, buffer_deg: float = PLACES_BUFFER_DEG) -> list[float]:
    """Expand pilot [west, south, east, north] so nearby out-of-zone places appear."""
    west, south, east, north = bounds
    return [
        round(max(-180.0, float(west) - buffer_deg), 4),
        round(max(-90.0, float(south) - buffer_deg), 4),
        round(min(180.0, float(east) + buffer_deg), 4),
        round(min(90.0, float(north) + buffer_deg), 4),
    ]


def validate_query(query: dict | None) -> str:
    """Validate and normalize q without leaking raw user input in errors."""
    raw = (query or {}).get("q")
    if not isinstance(raw, str):
        raise Problem(400, "query", "Provide a search query between 2 and 80 characters.")
    trimmed = raw.strip()
    if not (MIN_QUERY_LEN <= len(trimmed) <= MAX_QUERY_LEN):
        raise Problem(400, "query", "Search query must be between 2 and 80 characters.")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in trimmed):
        raise Problem(400, "query", "Search query contains unsupported control characters.")
    collapsed = " ".join(trimmed.split())
    if not (MIN_QUERY_LEN <= len(collapsed) <= MAX_QUERY_LEN):
        raise Problem(400, "query", "Search query must be between 2 and 80 characters.")
    return collapsed


def place_cache_key(normalized_query: str, bbox: list[float], max_results: int, region: str) -> str:
    """Hash normalized query so raw user searches are never stored as cache keys."""
    identity = [normalized_query.casefold(), bbox, max_results, region, "geo-places-search-text-v1"]
    return "PLACE#" + hashlib.sha256(_encode(identity).encode("utf-8")).hexdigest()


def parse_search_text_response(payload: dict, max_results: int = DEFAULT_MAX_RESULTS) -> list[dict]:
    """Convert a geo-places SearchText response to the frontend /v1/places contract."""
    items = payload.get("ResultItems") if isinstance(payload, dict) else None
    if not isinstance(items, list):
        return []
    places: list[dict] = []
    seen_ids: set[str] = set()
    for item in items:
        if not isinstance(item, dict):
            continue
        place_id = item.get("PlaceId")
        title = item.get("Title")
        pos = item.get("Position")
        if not isinstance(place_id, str) or not place_id.strip():
            continue
        if not isinstance(title, str) or not title.strip():
            continue
        if not isinstance(pos, (list, tuple)) or len(pos) != 2 or not all(_is_finite_number(v) for v in pos):
            continue
        lon, lat = float(pos[0]), float(pos[1])
        if not (-180.0 <= lon <= 180.0 and -90.0 <= lat <= 90.0):
            continue
        pid = place_id.strip()
        if pid in seen_ids:
            continue
        name = title.strip()
        address_obj = item.get("Address")
        label = address_obj.get("Label") if isinstance(address_obj, dict) else None
        address = label.strip() if isinstance(label, str) and label.strip() else name
        places.append({"id": pid, "name": name, "address": address, "coord": [lon, lat]})
        seen_ids.add(pid)
        if len(places) >= max_results:
            break
    return places


def _valid_cached_places(value) -> bool:
    if not isinstance(value, list):
        return False
    for entry in value:
        if not isinstance(entry, dict):
            return False
        if not all(isinstance(entry.get(k), str) and entry[k].strip() for k in ("id", "name", "address")):
            return False
        coord = entry.get("coord")
        if not isinstance(coord, list) or len(coord) != 2 or not all(_is_finite_number(v) for v in coord):
            return False
        if not (-180.0 <= coord[0] <= 180.0 and -90.0 <= coord[1] <= 90.0):
            return False
    return True


def _create_client(region: str):
    """Lazily import boto3 so local dev and tests remain stdlib-only."""
    try:
        import boto3
        from botocore.config import Config
    except ImportError as exc:
        raise Problem(503, "places_unavailable", "Place search is not available.") from exc
    config = Config(connect_timeout=3, read_timeout=5, retries={"max_attempts": 1})
    try:
        return boto3.client("geo-places", region_name=region, config=config)
    except Exception as exc:
        if type(exc).__name__ in ("UnknownServiceError", "NoRegionError"):
            raise Problem(503, "places_unavailable", "Place search is not available in this runtime.") from exc
        raise Problem(502, "provider", "Place search provider failed.") from exc


def _call_search_text(text: str, bbox: list[float], max_results: int, region: str, client=None) -> list[dict]:
    if client is None:
        client = _create_client(region)
    response = _provider_call(lambda: client.search_text(
        QueryText=text,
        MaxResults=max_results,
        Filter={
            "BoundingBox": bbox,
            "IncludeCountries": ["IND"],
        },
    ))
    return parse_search_text_response(response, max_results=max_results)


def _provider_call(call):
    """Run one Amazon Location request, mapping its failures to API problems."""
    try:
        return call()
    except Problem:
        raise
    except Exception as exc:
        name = type(exc).__name__
        if name in ("NoCredentialsError", "PartialCredentialsError"):
            raise Problem(503, "places_unavailable", "Place search is not configured.") from exc
        if name == "ClientError" and hasattr(exc, "response"):
            code = str((exc.response or {}).get("Error", {}).get("Code", ""))
            if code in _THROTTLED_CODES:
                raise Problem(429, "rate_limited", "Place search is temporarily rate limited.") from exc
            if code in _UNAVAILABLE_CODES:
                raise Problem(503, "places_unavailable", "Place search is not configured.") from exc
            if code == "ValidationException":
                raise Problem(400, "query", "Search query was not accepted.") from exc
        raise Problem(502, "provider", "Place search provider failed.") from exc


def search_places(
    query: dict | None,
    log: dict,
    *,
    cache=None,
    bounds,
    buffer_deg: float = PLACES_BUFFER_DEG,
    max_results: int = DEFAULT_MAX_RESULTS,
    client=None,
) -> dict:
    """Validate query, check hashed cache, and query Amazon Location Service once."""
    text = validate_query(query)
    # Privacy: never log the search text or returned addresses/coordinates.
    log["query_len"] = len(text)

    if client is None and not is_enabled():
        raise Problem(503, "places_unavailable", "Place search is not configured.")

    bbox = search_bounds(bounds, buffer_deg=buffer_deg)
    region = configured_region()
    key = place_cache_key(text, bbox, max_results, region)

    def lookup():
        places = None
        if cache is not None:
            try:
                cached = cache.read(key)
                if cached is not None:
                    if _valid_cached_places(cached):
                        places = cached
                    else:
                        log["places_cache_repair"] = True
            except Exception:
                # Cache read failures must not crash search, though log stays private.
                log["places_cache_error"] = True
        log["places_cache_hit"] = places is not None
        if places is None:
            import time

            places = _call_search_text(text, bbox, max_results, region, client=client)
            log["provider"] = "success"
            if cache is not None:
                try:
                    cache.write(key, places, expires=int(time.time()) + CACHE_TTL_S)
                except Exception:
                    log["places_cache_error"] = True
        return places

    with _PLACE_LOCKS[hash(key) % len(_PLACE_LOCKS)]:
        results = lookup()
    log["result_count"] = len(results)
    return {"places": results}


# ---------------------------------------------------------------------------
# Reverse geocoding: the address of a dropped pin
# ---------------------------------------------------------------------------

REVERSE_PRECISION = 4  # ~11 m: pins this close share one cached answer.


def validate_point(query: dict | None, bbox: list[float]) -> tuple[float, float]:
    """Parse lon/lat and require them inside the search area. Errors never echo the input."""
    try:
        lon = float((query or {}).get("lon"))
        lat = float((query or {}).get("lat"))
    except (TypeError, ValueError):
        raise Problem(400, "coordinates", "Provide lon and lat as numbers.") from None
    if not (math.isfinite(lon) and math.isfinite(lat)):
        raise Problem(400, "coordinates", "Provide lon and lat as numbers.")
    west, south, east, north = bbox
    if not (west <= lon <= east and south <= lat <= north):
        raise Problem(400, "coordinates", "That point is outside the area we cover.")
    return round(lon, REVERSE_PRECISION), round(lat, REVERSE_PRECISION)


def reverse_cache_key(lon: float, lat: float, region: str) -> str:
    """Hashed like search keys, so stored keys never reveal where someone dropped a pin."""
    identity = [lon, lat, region, "geo-places-reverse-geocode-v1"]
    return "PLACE#" + hashlib.sha256(_encode(identity).encode("utf-8")).hexdigest()


def _call_reverse_geocode(lon: float, lat: float, region: str, client=None) -> list[dict]:
    if client is None:
        client = _create_client(region)
    response = _provider_call(lambda: client.reverse_geocode(QueryPosition=[lon, lat], MaxResults=1))
    # ReverseGeocode result items have the same PlaceId/Title/Address/Position shape as SearchText.
    return parse_search_text_response(response, max_results=1)


def reverse_place(
    query: dict | None,
    log: dict,
    *,
    cache=None,
    bounds,
    buffer_deg: float = PLACES_BUFFER_DEG,
    client=None,
) -> dict:
    """The nearest address to a point, or None. Cached for an hour under a hashed key."""
    bbox = search_bounds(bounds, buffer_deg=buffer_deg)
    lon, lat = validate_point(query, bbox)
    # Privacy: never log the point or the returned address.
    if client is None and not is_enabled():
        raise Problem(503, "places_unavailable", "Place search is not configured.")
    region = configured_region()
    key = reverse_cache_key(lon, lat, region)

    places = None
    if cache is not None:
        try:
            cached = cache.read(key)
            if cached is not None and _valid_cached_places(cached):
                places = cached
        except Exception:
            log["places_cache_error"] = True
    log["places_cache_hit"] = places is not None
    if places is None:
        import time

        places = _call_reverse_geocode(lon, lat, region, client=client)
        log["provider"] = "success"
        if cache is not None:
            try:
                cache.write(key, places, expires=int(time.time()) + CACHE_TTL_S)
            except Exception:
                log["places_cache_error"] = True
    log["result_count"] = len(places)
    return {"place": places[0] if places else None}
