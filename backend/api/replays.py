"""Offline replay bundles. The local CLI is the only writer."""
import json
import math
import os
import re
import tempfile
from datetime import date

from . import service
from .adapters import Problem
from .cache import encode
from .synthetic import rank_saved

REPLAY_ID = re.compile(r"[a-zA-Z0-9_-]{1,64}")
MAX_BYTES = 4 * 1024 * 1024
INVALID = (ValueError, TypeError, KeyError, IndexError, AttributeError,
           OverflowError, RecursionError, OSError, Problem)


def ensure(condition, message):
    if not condition:
        raise ValueError(message)


def check_segments(route):
    segments = route["segments"]
    ensure(isinstance(segments, list) and segments, "Missing segments")
    for segment in segments:
        service.point(segment["midpoint"])
        ensure(segment["road_class"] in ("major", "road", "street", "path", "unknown"),
               "Unknown road class")
        for key in ("length_m", "duration_s"):
            ensure(service.number(segment[key]) and segment[key] > 0, "Invalid segment")
    for part, total in (("length_m", "distance_m"), ("duration_s", "duration_s")):
        ensure(math.isclose(sum(seg[part] for seg in segments), route[total], rel_tol=0.01),
               "Segment totals differ from route")


class SavedScores:
    """Use saved per-route estimates only for their exact departure and trip."""
    def __init__(self, routes, options):
        self.rows = {}
        expected = {r["route_id"] for r in routes}
        ensure(len(options) == 8, "Expected eight departures")
        for option in options:
            departure = option["departure_utc"]
            scores = option["scores"]
            ensure(len(scores) == len(routes) and {x["route_id"] for x in scores} == expected,
                   "Saved routes and scores differ")
            for score in scores:
                quality = score["quality"]
                ensure(quality in ("limited", "adequate", "unavailable"), "Invalid quality")
                ensure((score["dose_ug"] is None) == (quality == "unavailable"), "Invalid dose")
                for key in ("mean_pm25_ug_m3", "nearest_station_m", "max_nearest_station_m"):
                    value = score.get(key)
                    ensure(value is None or (service.number(value) and value >= 0), "Invalid estimate")
                self.rows[departure, score["route_id"]] = score

    def score(self, route, departure_utc, mode, snapshot):
        return self.rows[departure_utc, route["route_id"]]

    # Ignore stored rankings and derive summaries from the supplied doses.
    rank = staticmethod(rank_saved)


def validate(bundle, replay_id):
    ensure(isinstance(replay_id, str) and REPLAY_ID.fullmatch(replay_id), "Invalid replay ID")
    meta, snapshot, query = bundle["manifest"], bundle["snapshot"], bundle["query"]
    ensure(meta["replay_id"] == replay_id and meta["snapshot_id"] == snapshot["snapshot_id"],
           "Manifest ID mismatch")
    for value in (meta["source"], meta["license"], bundle["route_provenance"]):
        ensure(isinstance(value, str) and value.strip(), "Missing attribution")
    if service.measured_replay(snapshot):
        ensure(meta["forecast_issued_at_utc"] is None, "Measured replay has no forecast issuance")
    else:
        service.utc(meta["forecast_issued_at_utc"])
    if "route_retrieval" in meta:
        retrieval = meta["route_retrieval"]
        ensure(all(isinstance(retrieval[key], str) and retrieval[key].strip()
                   for key in ("provider", "profile", "attribution")), "Missing route retrieval provenance")
        if "retrieved_at_utc" in retrieval:
            service.utc(retrieval["retrieved_at_utc"])
        else:
            retrieved_day = retrieval["retrieved_date_utc"]
            ensure(date.fromisoformat(retrieved_day).isoformat() == retrieved_day, "Invalid route retrieval date")
    service.validate_snapshot(snapshot, "recorded")
    ensure("demo_durations_s" not in bundle and "demo_mean_pm25" not in bundle,
           "Demo fixtures cannot be used as recordings")
    ensure(set(query) == {"start", "end", "mode"} and query["mode"] in ("run", "walk", "cycle"),
           "Invalid saved query")
    start, end = (service.point(query[key], True) for key in ("start", "end"))
    ensure(start != end, "Trip endpoints must differ")
    day = date.fromisoformat(meta["date_local"])
    ensure(day.isoformat() == meta["date_local"], "Expected YYYY-MM-DD")
    first = service.utc(meta["date_local"] + "T00:30:00Z")
    curve = snapshot["hourly_curve"]
    ensure(service.utc(curve[0]["time_utc"]) <= first, "Missing first departure")
    routes = bundle["routes"]
    service.validate_routes(routes)
    service.check_arrival(first, routes, service.utc(curve[-1]["time_utc"]))
    for route in routes:
        check_segments(route)
    if "options" in bundle:
        saved = SavedScores(routes, bundle["options"])
        service.departures(first, routes, snapshot, query["mode"], saved)
    encode(bundle)  # Reject unrepresentable values including NaN.
    return dict(query, data_mode="recorded", replay_id=replay_id, date_local=day.isoformat())


def read(path):
    ensure(path.is_file() and not path.is_symlink() and path.stat().st_size <= MAX_BYTES, "Invalid replay file")
    return json.loads(path.read_text(encoding="utf-8"))


def directory():
    if hasattr(service.cache, "path"):
        return service.cache.path.parent / "replays"
    return service.FIXTURES / "recorded"


def import_bundle(path):
    bundle = read(path)
    replay_id = bundle["manifest"]["replay_id"]
    validate(bundle, replay_id)
    folder = directory()
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    target = folder / (replay_id + ".json")
    # Publish only a complete file. link() fails if another import already won.
    with tempfile.NamedTemporaryFile(dir=folder, mode="w", encoding="utf-8") as temp:
        json.dump(bundle, temp, allow_nan=False, ensure_ascii=False, separators=(",", ":"))
        temp.flush()
        os.link(temp.name, target)
    return replay_id


def get(replay_id):
    if not isinstance(replay_id, str) or not REPLAY_ID.fullmatch(replay_id):
        raise Problem(400, "replay", "A valid replay_id is required.")
    path = directory() / (replay_id + ".json")
    if not path.is_file():
        raise Problem(422, "replay", "Replay unavailable.")
    try:
        bundle = read(path)
        validate(bundle, replay_id)
    except INVALID as exc:
        raise Problem(422, "invalid_replay", "Replay failed validation.") from exc
    # Do not accept adapter overrides from imported JSON.
    result = {key: bundle[key] for key in ("query", "snapshot", "route_provenance", "routes", "manifest")}
    if "options" in bundle:
        result["adapter"] = SavedScores(bundle["routes"], bundle["options"])
    return result


def catalog():
    items = []
    rejected = 0
    for path in sorted(directory().glob("*.json")):
        try:
            bundle = read(path)
            request = validate(bundle, path.stem)
            items.append(dict(request=request, snapshot_id=bundle["snapshot"]["snapshot_id"],
                              source=bundle["manifest"]["source"], license=bundle["manifest"]["license"],
                              scoring="saved" if "options" in bundle else "modules"))
        except INVALID:
            rejected += 1
    return dict(items=items, rejected=rejected)
