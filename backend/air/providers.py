"""Fetch and normalize OpenAQ observations and Open-Meteo CAMS forecasts."""

from collections import defaultdict
from datetime import datetime, timedelta, timezone
import json
import math
import os
from pathlib import Path
from typing import Any, Sequence
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from uuid import uuid4

from .assumptions import MODEL_VERSION, mode_assumptions
from .geo import (COLOCATED_DISTANCE_M, MONITOR_BUFFER_M, MONITOR_SEARCH_BOUNDS,
                  PILOT_BOUNDS, haversine_m, in_pilot, within_monitor_buffer)


OPENAQ_URL = "https://api.openaq.org/v3"
METEO_URL = "https://air-quality-api.open-meteo.com/v1/air-quality"
MAX_AGE = timedelta(hours=3)
MIN_STATIONS = 3
MIN_HOURLY_COVERAGE = 75
UNIT = "µg/m³"


class InsufficientStationCoverage(ValueError):
    """No recent completed hour has enough distinct usable monitoring sites."""


def utc(value: str) -> datetime:
    timestamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if timestamp.utcoffset() != timedelta(0):
        raise ValueError("Expected a UTC timestamp")
    return timestamp


def iso(value: datetime) -> str:
    return value.isoformat().replace("+00:00", "Z")


def valid_pm25(value: Any) -> bool:
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def pm25_unit(value: str) -> bool:
    return value in ("µg/m³", "μg/m³", "ug/m3")


def valid_hourly_coverage(coverage: Any) -> bool:
    return valid_pm25(coverage) and coverage >= MIN_HOURLY_COVERAGE


def load_validation_report(path: str | Path) -> dict[str, Any]:
    """Load a locally generated, model-compatible historical validation report."""
    report = json.loads(Path(path).read_text(encoding="utf-8"))
    if (not isinstance(report, dict) or report.get("data_mode") != "recorded"
            or report.get("model_version") != MODEL_VERSION or report.get("units") != UNIT
            or not isinstance(report.get("rows"), list)
            or type(report.get("sample_count")) is not int or report["sample_count"] <= 0
            or not all(valid_pm25(report.get(key)) for key in ("mae_ug_m3", "rmse_ug_m3"))):
        raise ValueError("Incompatible historical validation report")
    if report.get("summary_only") is True:
        period = report.get("time_range_utc")
        sources = report.get("sources")
        if (report["rows"] or type(report.get("station_count")) is not int
                or not 1 <= report["station_count"] <= report["sample_count"]
                or not isinstance(period, list) or len(period) != 2
                or not all(isinstance(stamp, str) for stamp in period)
                or utc(period[0]) > utc(period[1])
                or not isinstance(sources, list) or not sources
                or not all(isinstance(source, str) and source.strip() for source in sources)):
            raise ValueError("Invalid historical validation summary")
    elif (report["sample_count"] != len(report["rows"])
          or any(not isinstance(row, dict) or not valid_pm25(row.get("observed"))
                 or not valid_pm25(row.get("predicted")) for row in report["rows"])):
        raise ValueError("Invalid observed or predicted values in validation report")
    json.dumps(report, allow_nan=False)
    return report


def request_json(url: str, params: dict[str, Any], key: str | None = None) -> dict[str, Any]:
    headers = {"Accept": "application/json"}
    if key:
        headers["X-API-Key"] = key
    request = Request(f"{url}?{urlencode(params)}", headers=headers)
    with urlopen(request, timeout=10) as response:
        return json.load(response)


def openaq_rows(path: str, params: dict[str, Any], key: str) -> list[dict[str, Any]]:
    rows = []
    page = 1
    while True:
        payload = request_json(f"{OPENAQ_URL}/{path}", dict(params, limit=100, page=page), key)
        batch = payload["results"]
        rows.extend(batch)
        found = payload.get("meta", {}).get("found")
        if len(batch) < 100 or (isinstance(found, int) and len(rows) >= found):
            return rows
        page += 1


def discover_stations(key: str) -> list[dict[str, Any]]:
    return openaq_rows("locations", {"bbox": ",".join(map(str, MONITOR_SEARCH_BOUNDS)), "parameters_id": 2}, key)


def monitor_sensors(locations: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Keep stationary monitors with compatible PM2.5 sensors and coordinates."""
    stations = []
    for location in locations:
        c = location.get("coordinates") or {}
        lon, lat = c.get("longitude"), c.get("latitude")
        if (location.get("isMobile") is not False or location.get("isMonitor") is not True
                or not within_monitor_buffer(lon, lat)):
            continue
        for sensor in location.get("sensors", []):
            parameter = sensor["parameter"]
            if parameter["id"] == 2 and pm25_unit(parameter["units"]):
                stations.append({"station_id": str(location["id"]), "name": location["name"],
                                 "lon": lon, "lat": lat, "sensor_id": sensor["id"],
                                 "provider": location["provider"]["name"],
                                 "licenses": location.get("licenses"),
                                 "location_last_utc": (location.get("datetimeLast") or {}).get("utc")})
    return stations


def station_preference(row: dict[str, Any]) -> tuple[float, float, str]:
    """Prefer complete observations, then use provider identity as a stable tie-break."""
    coverage = row.get("coverage_pct")
    sensor = row.get("sensor_id")
    return (-(coverage if valid_pm25(coverage) else 0),
            sensor if type(sensor) is int else math.inf, row["station_id"])


def distinct_monitor_locations(observations: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    """Select one eligible hourly reading per station ID and colocated site."""
    selected = []
    seen_ids: set[str] = set()
    for row in sorted(observations, key=station_preference):
        station_id = row["station_id"]
        if station_id in seen_ids:
            continue
        seen_ids.add(station_id)
        if any(haversine_m(row["lon"], row["lat"], other["lon"], other["lat"]) <= COLOCATED_DISTANCE_M
               for other in selected):
            continue
        selected.append(row)
    return selected


def normalize_hours(station: dict[str, Any], rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Preserve the actual aggregation interval; use its end as the reference time."""
    observations = []
    for row in rows:
        parameter = row["parameter"]
        coverage = row.get("coverage", {}).get("percentCoverage")
        if (parameter["id"] != 2 or not pm25_unit(parameter["units"])
                or not valid_pm25(row.get("value")) or row.get("flagInfo", {}).get("hasFlags") is not False
                or not valid_hourly_coverage(coverage)):
            continue
        period = row["period"]
        start = utc(period["datetimeFrom"]["utc"])
        end = utc(period["datetimeTo"]["utc"])
        if end - start != timedelta(hours=1):
            continue
        observations.append({**{k: v for k, v in station.items() if k != "location_last_utc"},
                             "pm25_ug_m3": row["value"], "unit": UNIT,
                             "observed_at_utc": iso(end), "interval_start_utc": iso(start),
                             "coverage_pct": coverage})
    return observations


def fetch_station_hours(station: dict[str, Any], start: datetime, end: datetime, key: str,
                        *, on_demand: bool = False) -> list[dict[str, Any]]:
    endpoint = "measurements/hourly" if on_demand else "hours"
    path = f"sensors/{station['sensor_id']}/{endpoint}"
    rows = openaq_rows(path,
                       {"datetime_from": iso(start), "datetime_to": iso(end)}, key)
    observations = normalize_hours(station, rows)
    for observation in observations:
        observation["source_request"] = {"url": f"{OPENAQ_URL}/{path}",
                                         "datetime_from": iso(start), "datetime_to": iso(end)}
    return observations


def select_anchor(observations: list[dict[str, Any]], fetched_at: datetime) -> tuple[datetime, list[dict[str, Any]]]:
    """Choose the newest common completed hour, with one reading per location."""
    groups: dict[datetime, dict[str, dict[str, Any]]] = defaultdict(dict)
    for observation in observations:
        end = utc(observation["observed_at_utc"])
        if timedelta(0) <= fetched_at - end <= MAX_AGE:
            station_id = observation["station_id"]
            previous = groups[end].get(station_id)
            if previous is None or station_preference(observation) < station_preference(previous):
                groups[end][station_id] = observation
    for end in sorted(groups, reverse=True):
        distinct = distinct_monitor_locations(list(groups[end].values()))
        if len(distinct) >= MIN_STATIONS:
            return end, sorted(distinct, key=lambda row: row["station_id"])
    raise InsufficientStationCoverage("No aligned recent hour with at least three distinct PM2.5 monitoring sites")


def forecast_parameters() -> dict[str, Any]:
    west, south, east, north = PILOT_BOUNDS
    return {"latitude": (south + north) / 2, "longitude": (west + east) / 2,
            "hourly": "pm2_5", "timezone": "GMT", "domains": "cams_global",
            "past_days": 1, "forecast_days": 3}


def fetch_forecast() -> dict[str, Any]:
    return request_json(METEO_URL, forecast_parameters())


def normalize_forecast(payload: dict[str, Any]) -> list[dict[str, Any]]:
    if payload["utc_offset_seconds"] != 0 or not pm25_unit(payload["hourly_units"]["pm2_5"]):
        raise ValueError("Unexpected forecast timezone or PM2.5 unit")
    hourly = payload["hourly"]
    times, values = hourly["time"], hourly["pm2_5"]
    if len(times) != len(values) or len(times) < 2:
        raise ValueError("Invalid forecast series")
    curve = []
    for time, value in zip(times, values):
        timestamp = datetime.fromisoformat(time)
        if timestamp.tzinfo is None:
            timestamp = timestamp.replace(tzinfo=timezone.utc)
        timestamp = utc(timestamp.isoformat())
        if not valid_pm25(value):
            raise ValueError("Missing or invalid forecast concentration")
        if curve and timestamp - utc(curve[-1]["time_utc"]) != timedelta(hours=1):
            raise ValueError("Forecast hours must be continuous")
        curve.append({"time_utc": iso(timestamp), "pm25_ug_m3": value, "unit": UNIT})
    return curve


def assemble_snapshot(observations: list[dict[str, Any]], forecast: dict[str, Any], fetched_at: datetime) -> dict[str, Any]:
    anchor, stations = select_anchor(observations, fetched_at)
    aligned_count = sum(utc(observation["observed_at_utc"]) == anchor for observation in observations)
    curve = normalize_forecast(forecast)
    first, last = utc(curve[0]["time_utc"]), utc(curve[-1]["time_utc"])
    morning = fetched_at.replace(hour=0, minute=30, second=0, microsecond=0)
    if morning < anchor:
        morning += timedelta(days=1)
    if not first <= anchor <= last or last < morning + timedelta(hours=4):
        raise ValueError("Forecast does not cover the reference hour and next morning")
    return {"snapshot_id": f"live-{uuid4().hex}", "data_mode": "live", "anchor_utc": iso(anchor),
            "fetched_at_utc": iso(fetched_at), "model_version": MODEL_VERSION, "stations": stations,
            "hourly_curve": curve, "sources": ["OpenAQ / " + ", ".join(sorted({s['provider'] for s in stations})), "Open-Meteo / CAMS Global"],
            "assumptions": mode_assumptions(),
            "warnings": ["Station values are hourly averages labelled by interval end.",
                         "Monitoring coverage includes nearby sites outside the route service area.",
                         "CAMS global is a regional model; forecast issuance time is unavailable."],
            "provenance": {"pilot_bounds": list(PILOT_BOUNDS), "monitor_bounds": list(MONITOR_SEARCH_BOUNDS),
                           "monitor_buffer_m": MONITOR_BUFFER_M, "colocated_distance_m": COLOCATED_DISTANCE_M,
                           "station_count_inside_pilot": sum(in_pilot(s["lon"], s["lat"]) for s in stations),
                           "aligned_reading_count": aligned_count, "duplicate_readings_removed": aligned_count - len(stations),
                           "station_min_coverage_pct": MIN_HOURLY_COVERAGE,
                           "station_source": OPENAQ_URL, "forecast_source": METEO_URL,
                           "forecast_request": forecast_parameters(),
                           "forecast_domain": "cams_global", "forecast_issued_at_utc": None,
                           "forecast_grid": {"lon": forecast.get("longitude"), "lat": forecast.get("latitude")},
                           "forecast_license": "CC BY 4.0"}}


def fetch_snapshot() -> dict[str, Any]:
    """M3's ingestion entry point; reads credentials from the process environment."""
    key = os.environ.get("OPENAQ_API_KEY")
    if not key:
        raise ValueError("OPENAQ_API_KEY is not configured")
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=5)
    stations = [station for station in monitor_sensors(discover_stations(key))
                if station["location_last_utc"]
                and timedelta(0) <= now - utc(station["location_last_utc"]) <= MAX_AGE]
    observations = [row for station in stations for row in fetch_station_hours(station, start, now, key)]
    forecast = fetch_forecast()
    # OpenAQ's materialized hourly data may lag behind the source measurements.
    # Ask for the equivalent on-demand aggregate only when the first pass lacks
    # a usable cohort. Keep one consistent aggregation source per snapshot.
    on_demand = False
    try:
        snapshot = assemble_snapshot(observations, forecast, datetime.now(timezone.utc))
    except InsufficientStationCoverage:
        on_demand = True
        observations = [row for station in stations
                        for row in fetch_station_hours(station, start, now, key, on_demand=True)]
        snapshot = assemble_snapshot(observations, forecast, datetime.now(timezone.utc))
    snapshot["provenance"]["station_hour_endpoint"] = "measurements/hourly" if on_demand else "hours"
    if on_demand:
        snapshot["warnings"].append("Precomputed hourly observations lacked recent coverage; OpenAQ on-demand hourly aggregates were used.")
    report_path = os.environ.get("AIR_VALIDATION_REPORT_PATH")
    if report_path:
        try:
            snapshot["validation"] = load_validation_report(report_path)
        except (OSError, ValueError, TypeError):
            snapshot["warnings"].append("The configured historical validation report is unavailable or incompatible.")
    return snapshot
