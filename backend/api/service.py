import json
import math
import re
import time
from threading import Lock
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from . import adapters
from .adapters import Problem
from .synthetic import SyntheticAdapters
from .cache import connect, route_key

cache = connect()
scheduler = None
# Bound lock memory even when clients send many distinct trips.
_ROUTE_LOCKS = [Lock() for _ in range(64)]

BOUNDS = [77.17, 28.57, 77.26, 28.66]
FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"


def utc(value):
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if dt.utcoffset() != timedelta(0):
        raise ValueError("Expected UTC")
    return dt


def iso(dt):
    return dt.isoformat().replace("+00:00", "Z")


def number(x):
    return type(x) is int or (type(x) is float and math.isfinite(x))


def point(pair, pilot=False):
    if not isinstance(pair, list) or len(pair) != 2 or not all(map(number, pair)):
        raise Problem(400, "coordinates", "Expected [longitude, latitude].")
    x, y = pair
    west, south, east, north = BOUNDS if pilot else [-180, -90, 180, 90]
    if not (west <= x <= east and south <= y <= north):
        raise Problem(422, "bounds", "Coordinates outside supported bounds.")
    return [float(x), float(y)]


def validate_snapshot(s, mode):
    anchor = utc(s["anchor_utc"])
    fetched = utc(s["fetched_at_utc"])
    if (s["data_mode"] != mode or not isinstance(s["sources"], list) or not s["sources"]
            or not all(isinstance(source, str) and source.strip() for source in s["sources"])
            or not isinstance(s["model_version"], str) or not s["model_version"]
            or not isinstance(s.get("assumptions", {}), dict)
            or not isinstance(s.get("warnings", []), list)
            or not re.fullmatch(r"[A-Za-z0-9_.-]{1,128}", s["snapshot_id"])
            or not timedelta(0) <= fetched - anchor <= timedelta(hours=3)):
        raise ValueError("Invalid metadata")
    if mode == "live" and not 0 <= time.time() - fetched.timestamp() <= 7200:
        raise Problem(503, "stale", "Live snapshot is stale or dated in the future.")
    ids = set()
    for station in s["stations"]:
        point([station["lon"], station["lat"]])
        if not all(isinstance(station[k], str) and station[k].strip() for k in ("station_id", "name")):
            raise ValueError("Missing station ID or name")
        ids.add(station["station_id"])
        if not timedelta(0) <= fetched - utc(station["observed_at_utc"]) <= timedelta(hours=3):
            raise ValueError("Invalid observation age")
    curve = s["hourly_curve"]
    times = [utc(row["time_utc"]) for row in curve]
    if len(ids) < 2 or len(times) < 2 or any(
            b - a != timedelta(hours=1) for a, b in zip(times, times[1:])):
        raise ValueError("Insufficient coverage")
    # Require at least one full Delhi slider window and 30 minutes for travel.
    morning = times[0].replace(hour=0, minute=30, second=0, microsecond=0)
    if morning < times[0]:
        morning += timedelta(days=1)
    if morning + timedelta(hours=4) > times[-1]:
        raise ValueError("Missing morning window")
    for row in s["stations"] + curve:
        pm = row["pm25_ug_m3"]
        if not number(pm) or pm < 0 or row.get("unit", "µg/m³") != "µg/m³":
            raise ValueError("Expected normalized PM2.5")
    return fetched.timestamp()


def load(query, log):
    mode = query.get("data_mode", "live")
    replay = query.get("replay_id")
    if mode not in ("live", "synthetic", "recorded") or (mode != "recorded" and replay is not None):
        raise Problem(400, "selection", "Check data_mode and replay_id.")
    log["data_mode"] = mode
    if mode != "synthetic" and "scenario" in query:
        raise Problem(400, "scenario", "Scenarios require data_mode=synthetic.")
    if mode == "live":
        key = cache.read("LATEST#pilot")
        bundle = {"snapshot": cache.read(key) if key else None}
    elif mode == "recorded":
        from .replays import get
        bundle = get(replay)
    else:
        path = FIXTURES / "synthetic.json"
        if scheduler and scheduler.mode == "synthetic":
            bundle = scheduler.demo_bundle()
        else:
            bundle = json.loads(path.read_text())
        demo = SyntheticAdapters(bundle, query.get("scenario", "standard"))
        bundle = {"snapshot": demo.fetch(), "adapter": demo,
                  "route_provenance": bundle["route_provenance"]}
    s = bundle["snapshot"]
    if not s:
        raise Problem(503, "missing", "No successful live refresh yet.")
    log["snapshot_age_s"] = int(time.time() - utc(s["fetched_at_utc"]).timestamp())
    validate_snapshot(s, mode)
    return bundle


def metadata(bundle):
    s = bundle["snapshot"]
    result = {k: s[k] for k in ("snapshot_id", "anchor_utc", "data_mode", "model_version",
                                "sources", "fetched_at_utc")}
    result["warnings"] = list(s.get("warnings", []))
    if s["data_mode"] == "synthetic":
        result["warnings"].append("Synthetic demo only. No measured pollution or verified routes.")
    if s["data_mode"] == "recorded":
        result["warnings"].append("Historical replay.")
        manifest = bundle["manifest"]
        result["replay"] = {key: manifest[key] for key in (
            "replay_id", "date_local", "source", "license", "forecast_issued_at_utc")}
        result["replay"]["scoring"] = "saved" if "adapter" in bundle else "modules"
    result["generated_at_utc"] = iso(datetime.now(timezone.utc))
    return result


def context(query, log):
    bundle = load(query, log)
    s = bundle["snapshot"]
    return dict(metadata(bundle), pilot_bounds=BOUNDS, stations=s["stations"],
                validation=s.get("validation"), grid=s.get("grid"),
                coverage_utc=[s["hourly_curve"][i]["time_utc"] for i in (0, -1)])


def routes_for(bundle, start, end, mode, log):
    source = bundle["snapshot"]["data_mode"]
    if source == "recorded":
        if not bundle.get("routes"):
            raise Problem(422, "fixture", "Replay has no saved routes.")
        if bundle["query"] != dict(start=start, end=end, mode=mode):
            raise Problem(422, "fixture", "Use the saved endpoints and mode for this replay.")
        return bundle["routes"], bundle["route_provenance"]

    adapter = bundle.get("adapter", adapters)
    key = route_key(start, end, mode)
    if source == "synthetic":
        key = adapter.cache_prefix + key
    with _ROUTE_LOCKS[hash(key) % len(_ROUTE_LOCKS)]:
        try:
            routes = cache.read(key)
            if routes is not None:
                validate_routes(routes)
        except (ValueError, TypeError, KeyError, Problem, IndexError, AttributeError):
            # Only disposable candidates can be rebuilt from the provider here.
            routes = None
            log["cache_repair"] = True
        log["cache_hit"] = routes is not None
        if routes is None:
            routes = adapter.candidates(start, end, mode)
            validate_routes(routes)
            log["provider"] = "success"
            cache.write(key, routes, expires=int(time.time()) + 3600)
    return routes, bundle.get("route_provenance", "OpenRouteService / © OpenStreetMap contributors")


def validate_routes(routes):
    if not routes:
        raise Problem(422, "no_routes", "No routes found.")
    if len(routes) > 3 or len({r["route_id"] for r in routes}) != len(routes):
        raise ValueError("Invalid candidates")
    for r in routes:
        if not isinstance(r["route_id"], str) or not r["route_id"]:
            raise ValueError("Invalid route ID")
        if not all(number(r[k]) and r[k] > 0 for k in ("distance_m", "duration_s")):
            raise ValueError("Invalid route metrics")
        if r["distance_m"] > 10000:
            raise Problem(422, "distance", "Routes must be 10 km or shorter.")
        geo = r["geometry"]
        if geo["type"] != "LineString" or len(geo["coordinates"]) < 2:
            raise ValueError("Invalid geometry")
        for xy in geo["coordinates"]:
            point(xy)


def option(routes, s, mode, departure, adapter):
    scores = []
    for r in routes:
        score = adapter.score(r, departure, mode, s)
        dose = score["dose_ug"]
        if dose is None or score["quality"] == "unavailable":
            score = dict(score, dose_ug=None, quality="unavailable")
        elif not number(dose) or dose < 0:
            raise ValueError("Invalid dose")
        scores.append(dict(score, route_id=r["route_id"]))
    durations = {r["route_id"]: r["duration_s"] for r in routes}
    doses = {x["route_id"]: x["dose_ug"] for x in scores}
    available = [k for k in doses if doses[k] is not None]
    ranking = adapter.rank(routes, scores)
    fast, low = ranking["fastest_route_id"], ranking["lowest_dose_route_id"]
    if fast not in durations:
        raise ValueError("Unknown fastest route")
    if low not in available:
        low = None
    detour = reduction = None
    if len(available) >= 2 and low and doses[fast] is not None:
        detour = durations[low] - durations[fast]
        if doses[fast] > 0:
            reduction = round(100 * (doses[fast] - doses[low]) / doses[fast], 2)
    return dict(departure_utc=departure, scores=scores, fastest_route_id=fast,
                lowest_dose_route_id=low, detour_s=detour, reduction_pct=reduction,
                incomplete=len(available) < len(routes))


def check_arrival(first, routes, last):
    if first + timedelta(minutes=210, seconds=max(r["duration_s"] for r in routes)) > last:
        raise Problem(422, "coverage", "Forecast ends before the last arrival.")


def departures(first, routes, snapshot, mode, adapter):
    return [option(routes, snapshot, mode, iso(first + timedelta(minutes=i*30)), adapter)
            for i in range(8)]


def compare(q, log):
    start, end = [point(q.get(k), True) for k in ("start", "end")]
    mode = q.get("mode")
    if mode not in ("walk", "run", "cycle") or start == end:
        raise Problem(422, "trip", "Choose distinct points and walk, run or cycle.")
    log["mode"] = mode
    try:
        day = date.fromisoformat(q.get("date_local"))
        if day.isoformat() != q["date_local"]:
            raise ValueError
    except (TypeError, ValueError):
        raise Problem(400, "date", "Expected date_local as YYYY-MM-DD.")
    first = datetime(day.year, day.month, day.day, 0, 30, tzinfo=timezone.utc)
    bundle = load(q, log)
    if "manifest" in bundle and bundle["manifest"]["date_local"] != q["date_local"]:
        raise Problem(422, "coverage", "Use the recorded date for this replay.")
    s = bundle["snapshot"]
    curve = s["hourly_curve"]
    last = utc(curve[-1]["time_utc"])
    if first < utc(curve[0]["time_utc"]) or first + timedelta(minutes=210) >= last:
        raise Problem(422, "coverage", "Date outside snapshot coverage.")
    routes, source = routes_for(bundle, start, end, mode, log)
    validate_routes(routes)
    log["route_count"] = len(routes)
    check_arrival(first, routes, last)
    adapter = bundle.get("adapter", adapters)
    options = departures(first, routes, s, mode, adapter)
    log["incomplete_slots"] = sum(o["incomplete"] for o in options)
    public = [{k: r[k] for k in ("route_id", "geometry", "distance_m", "duration_s")} for r in routes]
    return dict(metadata(bundle), routes=public, route_provenance=source, options=options,
                assumptions=assumptions_for(s, mode))


def assumptions_for(snapshot, mode):
    """M1's mode assumptions, plus M2's running pace so the UI can state it.

    Synthetic fixtures carry typed-in durations, so the pace is only stated
    for data whose run times the router actually computed."""
    result = dict(snapshot.get("assumptions", {}).get(mode, {}))
    if mode == "run" and snapshot.get("data_mode") != "synthetic":
        from routing.segments import configured_run_speed_kmh
        result["run_speed_km_h"] = configured_run_speed_kmh()
    return result


def health():
    """Local readiness. Never call external providers or return private error details."""
    checks = {"cache": "ok", "synthetic": "ok", "live_snapshot": "missing"}
    try:
        key = cache.read("LATEST#pilot")
        snapshot = cache.read(key) if key else None
    except Exception:
        checks.update(cache="unavailable", live_snapshot="unknown")
    else:
        if snapshot is not None:
            try:
                validate_snapshot(snapshot, "live")
                checks["live_snapshot"] = "fresh"
            except Problem as exc:
                checks["live_snapshot"] = "stale" if exc.code == "stale" else "invalid"
            except (ValueError, KeyError, AttributeError, TypeError, OverflowError):
                checks["live_snapshot"] = "invalid"
    try:
        load({"data_mode": "synthetic"}, {})
    except Exception:
        checks["synthetic"] = "invalid"
    ready = checks["cache"] == checks["synthetic"] == "ok"
    result = {"status": "ok" if ready else "degraded", "checks": checks}
    if scheduler:
        result["scheduler"] = scheduler.status
    return result
