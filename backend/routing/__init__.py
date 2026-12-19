"""Route candidate fetching, segment normalization, and exposure ranking."""

from .provider import (
    DEFAULT_ATTRIBUTION,
    MODE_PROFILES,
    ORS_BASE_URL,
    FixtureRouteProvider,
    get_candidate_routes,
    parse_ors_geojson,
)
from .rank import rank_candidates, recommend_by_arrival_deadline, summarize_comparison
from .segments import (
    DEFAULT_RUN_SPEED_KMH,
    MAX_ROUTE_DISTANCE_M,
    MAX_SEGMENT_LENGTH_M,
    ROAD_CLASSES,
    WAYTYPE_TO_ROAD_CLASS,
    build_route,
    deduplicate_routes,
    haversine_m,
    stable_route_id,
    validate_route,
)

__all__ = [
    "DEFAULT_ATTRIBUTION",
    "DEFAULT_RUN_SPEED_KMH",
    "FixtureRouteProvider",
    "MAX_ROUTE_DISTANCE_M",
    "MAX_SEGMENT_LENGTH_M",
    "MODE_PROFILES",
    "ORS_BASE_URL",
    "ROAD_CLASSES",
    "WAYTYPE_TO_ROAD_CLASS",
    "build_route",
    "deduplicate_routes",
    "get_candidate_routes",
    "haversine_m",
    "parse_ors_geojson",
    "rank_candidates",
    "recommend_by_arrival_deadline",
    "stable_route_id",
    "summarize_comparison",
    "validate_route",
]
