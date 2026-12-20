"""Build the synthetic /v1/compare fixtures the frontend runs on before the API exists.

Routes and walking times are real: they come from the OSM foot router
(routing.openstreetmap.de, FOSSGIS OSRM), saved in osm-foot-routes/ with the
router's own duration for every stretch. No walking minute is typed in here.
Running has no router data anywhere (Google included), so running minutes are
the router's distances at a stated pace, RUN_SPEED_KM_H, shown to users.

Every *air* number is synthetic: concentrations come from the synthetic
stations in src/fixtures/synthetic-context.json, scored with the method M1
documents (IDW at segment midpoints, at each segment's arrival time,
dose = C x breathing rate x duration). Nothing is tuned to make a route win.

Run from frontend/:
  python3 scripts/make_fixtures.py --fetch   # ask the router again, save its answers
  python3 scripts/make_fixtures.py           # rebuild fixtures from the saved answers
"""

import hashlib
import json
import math
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT.parent / "backend"))
from routing.rank import arrival_deadline_plans

CONTEXT = json.loads((ROOT / "src/fixtures/synthetic-context.json").read_text())
SAVED = ROOT / "scripts/osm-foot-routes"
OUT = ROOT / "src/fixtures"
ROUTER = "https://routing.openstreetmap.de/routed-foot/route/v1/driving"
ROUTER_SOURCE = "routing.openstreetmap.de (FOSSGIS OSRM, foot profile), OpenStreetMap data (ODbL)"

# The demo trips. "via" adds one candidate through a named point, so a trip
# has a genuinely different alternative even when the router offers few.
TRIPS = {
    "india-gate_lodhi-garden": {
        "start": ("India Gate", [77.2295, 28.6129]),
        "end": ("Lodhi Garden", [77.2197, 28.5918]),
        "via": ("via-prithviraj-road", [77.2135, 28.6005]),
        "fixture": "synthetic-compare",
    },
    "khan-market_safdarjung-tomb": {
        "start": ("Khan Market", [77.2273, 28.6003]),
        "end": ("Safdarjung's Tomb", [77.2106, 28.5893]),
        "via": ("via-lodhi-garden", [77.2200, 28.5925]),
        "fixture": "synthetic-compare-khan-safdarjung",
    },
}

# Synthetic regional hourly curve: a multiplier on station values, keyed by UTC hour.
# 00:30Z = 06:00 IST. Uniform across space, so it scales every route alike.
HOURLY_FACTOR = {0: 1.00, 1: 1.03, 2: 1.05, 3: 0.98, 4: 0.92, 5: 0.86}

RUN_SPEED_KM_H = 8  # an easy running pace; stated to users, since no router has running times
RATE_L_MIN = {m["mode"]: m["breathing_rate_l_min"] for m in CONTEXT["modes"]}
IDW_POWER, IDW_NEAREST = 2, 5
ANCHOR = datetime(2026, 12, 18, 0, 30, tzinfo=timezone.utc)
SLOTS = [ANCHOR + timedelta(minutes=30 * i) for i in range(8)]  # 06:00 .. 09:30 IST


def haversine_m(a, b):
    lon1, lat1, lon2, lat2 = map(math.radians, (*a, *b))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * 6_371_000 * math.asin(math.sqrt(h))


def hourly_factor(t):
    """Linear interpolation of the hourly curve between hour marks (hh:30Z)."""
    hours = (t - ANCHOR).total_seconds() / 3600
    lo = math.floor(hours)
    frac = hours - lo
    a, b = HOURLY_FACTOR[lo], HOURLY_FACTOR[lo + 1]
    return a + (b - a) * frac


def idw(point, t):
    """Synthetic background PM2.5 at a point and time, plus nearest station distance."""
    near = sorted(((haversine_m(point, (s["lon"], s["lat"])), s["pm25_ug_m3"]) for s in CONTEXT["stations"]))[:IDW_NEAREST]
    weights = [1 / max(d, 1.0) ** IDW_POWER for d, _ in near]
    value = sum(w * v for w, (_, v) in zip(weights, near)) / sum(weights)
    return value * hourly_factor(t), near[0][0]


# ---------------------------------------------------------------------------
# Router: fetch once, save, then build offline from the saved answers
# ---------------------------------------------------------------------------


def ask_router(points):
    """One foot-router request. Returns its routes with per-stretch distances and durations."""
    path = ";".join(f"{lon},{lat}" for lon, lat in points)
    alternatives = "3" if len(points) == 2 else "false"
    url = f"{ROUTER}/{path}?overview=full&geometries=geojson&annotations=distance,duration&alternatives={alternatives}"
    # curl rather than urllib: macOS's command-line Python ships without CA certificates.
    for attempt in range(4):
        out = subprocess.run(["curl", "-sf", "-A", "breathroute-fixture-builder", url], capture_output=True, text=True)
        if out.returncode == 0:
            try:
                body = json.loads(out.stdout)
                break
            except ValueError:
                pass
        time.sleep(3 * (attempt + 1))  # the public server rate-limits; back off and retry
    else:
        raise SystemExit(f"Router did not answer: {url}")
    routes = []
    for r in body["routes"]:
        # Legs share their joining point, so stretch lists simply concatenate.
        seg_d = [x for leg in r["legs"] for x in leg["annotation"]["distance"]]
        seg_t = [x for leg in r["legs"] for x in leg["annotation"]["duration"]]
        coords = r["geometry"]["coordinates"]
        assert len(seg_d) == len(seg_t) == len(coords) - 1, "router stretches don't line up with the geometry"
        routes.append({"coordinates": coords, "distance_m": r["distance"], "duration_s": r["duration"],
                       "segment_distance_m": seg_d, "segment_duration_s": seg_t})
    return routes


def fetch_trip(trip_id, trip):
    """Direct alternatives plus one 'via' candidate; near-duplicates (within 3% length) dropped."""
    start, end, (via_label, via) = trip["start"][1], trip["end"][1], trip["via"]
    found = [(f"direct-{i + 1}", r) for i, r in enumerate(ask_router([start, end]))]
    time.sleep(2)
    found += [(via_label, r) for r in ask_router([start, via, end])]
    kept = []
    for label, r in found:
        if all(abs(r["distance_m"] - k["distance_m"]) / k["distance_m"] > 0.03 for k in kept):
            kept.append(dict(r, label=label))
    saved = {
        "source": ROUTER_SOURCE,
        "fetched_utc": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "request": f"{trip['start'][0]} {start} to {trip['end'][0]} {end}; alternatives=3; plus one candidate {via_label} {via}",
        "routes": kept,
    }
    (SAVED / f"{trip_id}.json").write_text(json.dumps(saved, indent=1))
    print(f"{trip_id}: saved {len(kept)} routes",
          [(k["label"], round(k["distance_m"]), round(k["duration_s"] / 60, 1)) for k in kept])


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------


def build_route(raw, mode):
    """Walking: the router's own time for every stretch. Running: router distances at RUN_SPEED_KM_H."""
    coords = [[round(x, 6), round(y, 6)] for x, y in raw["coordinates"]]
    if mode == "walk":
        durations = list(raw["segment_duration_s"])
    else:
        durations = [d / (RUN_SPEED_KM_H / 3.6) for d in raw["segment_distance_m"]]
    route_id = "r-" + hashlib.sha1(json.dumps([mode, coords]).encode()).hexdigest()[:8]
    route = {
        "route_id": route_id,
        "geometry": {"type": "LineString", "coordinates": coords},
        "distance_m": round(sum(raw["segment_distance_m"])),
        "duration_s": round(sum(durations)),
    }
    return route, coords, durations


def score(route, coords, durations, departure, mode):
    elapsed, dose, weighted, total = 0.0, 0.0, 0.0, 0.0
    segment_pm25, nearest = [], []
    for (a, b), dur in zip(zip(coords, coords[1:]), durations):
        mid = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
        at = departure + timedelta(seconds=elapsed + dur / 2)
        c, near_m = idw(mid, at)
        dose += c * (RATE_L_MIN[mode] / 1000) * (dur / 60)
        weighted += c * dur
        total += dur
        elapsed += dur
        segment_pm25.append(round(c, 1))
        nearest.append(near_m)
    max_near = max(nearest)
    return {
        "route_id": route["route_id"],
        "dose_ug": round(dose, 1),
        "mean_pm25_ug_m3": round(weighted / total, 1),
        "nearest_station_m": round(min(nearest)),
        "max_nearest_station_m": round(max_near),
        "quality": "adequate" if max_near <= 2000 else "limited",
        "notes": ["Synthetic stations and hourly curve; illustrative only."],
        "segment_pm25_ug_m3": segment_pm25,
    }


def pick(scores, routes):
    by_id = {r["route_id"]: r for r in routes}
    fastest = min(routes, key=lambda r: (r["duration_s"], r["route_id"]))["route_id"]
    valid = [s for s in scores if s["dose_ug"] is not None]
    lowest = (
        min(valid, key=lambda s: (s["dose_ug"], by_id[s["route_id"]]["duration_s"], s["route_id"]))["route_id"]
        if valid
        else None
    )
    return fastest, lowest


def compare_payload(saved, mode, trip_id):
    built = [build_route(raw, mode) for raw in saved["routes"]]
    routes = [r for r, _, _ in built]
    options = []
    for departure in SLOTS:
        scores = [score(r, c, d, departure, mode) for r, c, d in built]
        fastest, lowest = pick(scores, routes)
        options.append(
            {
                "departure_utc": departure.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "scores": scores,
                "fastest_route_id": fastest,
                "lowest_dose_route_id": lowest,
            }
        )
    return {
        "request_id": f"fixture-{trip_id}-{mode}",
        "snapshot_id": CONTEXT["snapshot_id"],
        "data_mode": "synthetic",
        "anchor_utc": CONTEXT["anchor_utc"],
        "generated_at_utc": "2026-12-18T00:41:00Z",
        "model_version": CONTEXT["model_version"],
        "routes": routes,
        "options": options,
        "assumptions": {
            "breathing_rate_l_min": RATE_L_MIN[mode],
            "road_factors_version": "none (all factors 1.0)",
            "run_speed_km_h": RUN_SPEED_KM_H if mode == "run" else None,
            "route_geometry_source": saved["source"],
            "walk_time_source": "router" if mode == "walk" else None,
        },
        "warnings": ["Synthetic example only: real walking geometry, illustrative air-quality numbers."],
    }


# ---------------------------------------------------------------------------
# Edge-case variants, served with ?fixture=<name>. Each states exactly how it
# was altered from the run payload, in code and in the payload's warnings.
# They exist to test how the UI explains each situation, nothing else.
# ---------------------------------------------------------------------------


def variant(base, name, warning):
    v = json.loads(json.dumps(base))
    v["request_id"] = f"fixture-{name}"
    v["warnings"] = v["warnings"] + [warning]
    return v


def repick(v):
    for opt in v["options"]:
        opt["fastest_route_id"], opt["lowest_dose_route_id"] = pick(opt["scores"], v["routes"])


def make_variants(run):
    out = {}

    # Constructed: the second route's estimates scaled by 0.85, so the lower-dose
    # route differs from the fastest. Our model never produced this on its own.
    v = variant(run, "different", "Test scenario: one route's estimates were lowered to show a trade-off.")
    second = v["routes"][1]["route_id"]
    for opt in v["options"]:
        for sc in opt["scores"]:
            if sc["route_id"] == second:
                sc["dose_ug"] = round(sc["dose_ug"] * 0.85, 1)
                sc["mean_pm25_ug_m3"] = round(sc["mean_pm25_ug_m3"] * 0.85, 1)
                sc["segment_pm25_ug_m3"] = [round(x * 0.85, 1) for x in sc["segment_pm25_ug_m3"]]
    repick(v)
    out["different"] = v

    # Only the fastest route returned.
    v = variant(run, "single-route", "Test scenario: only one route was returned.")
    keep = v["routes"][0]["route_id"]
    v["routes"] = v["routes"][:1]
    for opt in v["options"]:
        opt["scores"] = [sc for sc in opt["scores"] if sc["route_id"] == keep]
    repick(v)
    out["single-route"] = v

    # No usable estimate for any route.
    v = variant(run, "missing-scores", "Test scenario: no route has an estimate.")
    for opt in v["options"]:
        for sc in opt["scores"]:
            sc.update(dose_ug=None, mean_pm25_ug_m3=None, quality="unavailable", segment_pm25_ug_m3=None,
                      notes=["Station coverage unavailable for this route."])
    repick(v)
    out["missing-scores"] = v

    # The longest route has no estimate.
    v = variant(run, "partial-coverage", "Test scenario: one route has no estimate.")
    last = v["routes"][-1]["route_id"]
    for opt in v["options"]:
        for sc in opt["scores"]:
            if sc["route_id"] == last:
                sc.update(dose_ug=None, mean_pm25_ug_m3=None, quality="unavailable", segment_pm25_ug_m3=None,
                          notes=["Part of this route is outside station coverage."])
    repick(v)
    out["partial-coverage"] = v
    return out


if __name__ == "__main__":
    if "--fetch" in sys.argv:
        for trip_id, trip in TRIPS.items():
            fetch_trip(trip_id, trip)
            time.sleep(2)
    demo_run = None
    for trip_id, trip in TRIPS.items():
        saved = json.loads((SAVED / f"{trip_id}.json").read_text())
        for mode in ("walk", "run"):
            payload = compare_payload(saved, mode, trip_id)
            payload["arrival_plans"] = arrival_deadline_plans(payload["routes"], payload["options"])
            (OUT / f"{trip['fixture']}-{mode}.json").write_text(json.dumps(payload, separators=(",", ":")))
            first = payload["options"][0]
            print(trip_id, mode, [(r["route_id"], r["distance_m"], round(r["duration_s"] / 60, 1)) for r in payload["routes"]])
            print("  06:00", [(s["route_id"], s["dose_ug"]) for s in first["scores"]],
                  "fastest", first["fastest_route_id"], "lowest", first["lowest_dose_route_id"])
            if trip_id == "india-gate_lodhi-garden" and mode == "run":
                demo_run = payload
    # Edge-case variants are built from the main demo trip in run mode.
    for name, payload in make_variants(demo_run).items():
        payload["arrival_plans"] = arrival_deadline_plans(payload["routes"], payload["options"])
        (OUT / f"variant-{name}.json").write_text(json.dumps(payload, separators=(",", ":")))
        o = payload["options"][0]
        print(f"variant {name}: fastest {o['fastest_route_id']} lowest {o['lowest_dose_route_id']}")
