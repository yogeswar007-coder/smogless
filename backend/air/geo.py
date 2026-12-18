"""Shared geographic bounds and distance calculations for the Delhi pilot."""

import math
from typing import Any


EARTH_RADIUS_M = 6_371_000.0
PILOT_BOUNDS = (77.17, 28.57, 77.26, 28.66)
MONITOR_BUFFER_M = 5_000.0
COLOCATED_DISTANCE_M = 1.0

_west, _south, _east, _north = PILOT_BOUNDS
_latitude_margin = math.degrees(MONITOR_BUFFER_M / EARTH_RADIUS_M)
# Use the northern edge of the expanded rectangle for the longitude margin.
# The rectangular API query encloses the rounded 5 km monitoring buffer.
_longitude_margin = math.degrees(MONITOR_BUFFER_M / (
    EARTH_RADIUS_M * math.cos(math.radians(_north + _latitude_margin))))
MONITOR_SEARCH_BOUNDS = (_west - _longitude_margin, _south - _latitude_margin,
                         _east + _longitude_margin, _north + _latitude_margin)


def valid_point(lon: Any, lat: Any) -> bool:
    return (type(lon) in (int, float) and type(lat) in (int, float)
            and -180 <= lon <= 180 and -90 <= lat <= 90)


def haversine_m(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    """Great-circle distance between WGS84 longitude/latitude points in metres."""
    lon1, lat1, lon2, lat2 = map(math.radians, (lon1, lat1, lon2, lat2))
    chord = (math.sin((lat2 - lat1) / 2) ** 2
             + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2)
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(min(1.0, max(0.0, chord))))


def in_pilot(lon: float, lat: float) -> bool:
    west, south, east, north = PILOT_BOUNDS
    return valid_point(lon, lat) and west <= lon <= east and south <= lat <= north


def within_monitor_buffer(lon: float, lat: float) -> bool:
    """Check a point against the rounded buffer around the small pilot rectangle."""
    if not valid_point(lon, lat):
        return False
    west, south, east, north = PILOT_BOUNDS
    nearest_lon = min(east, max(west, lon))
    nearest_lat = min(north, max(south, lat))
    return haversine_m(lon, lat, nearest_lon, nearest_lat) <= MONITOR_BUFFER_M
