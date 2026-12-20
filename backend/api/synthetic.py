"""Deterministic, explicitly synthetic stand-ins for the team integration points."""
import hashlib
import json
import math
from datetime import datetime
from urllib.error import HTTPError

from .adapters import Problem, provider


def rank_saved(routes, scores):
    durations = {r["route_id"]: r["duration_s"] for r in routes}
    doses = {s["route_id"]: s["dose_ug"] for s in scores if s["dose_ug"] is not None}
    return dict(fastest_route_id=min(durations, key=lambda k: (durations[k], k)),
                lowest_dose_route_id=min(doses, key=lambda k: (doses[k], durations[k], k),
                                         default=None))

class SyntheticAdapters:
    SCENARIOS = ("standard", "single", "partial", "unavailable", "no_routes", "quota")

    def __init__(self, fixture, scenario):
        if scenario not in self.SCENARIOS:
            raise Problem(400, "scenario", "Unknown synthetic scenario.")
        self.fixture = fixture
        self.scenario = scenario
        # Changes to route data and failure scenarios cannot reuse real candidates.
        digest = hashlib.sha256(json.dumps(fixture, sort_keys=True).encode()).hexdigest()
        self.cache_prefix = f"ROUTE#synthetic#{digest}#{scenario}#"

    def fetch_snapshot(self):
        return self.fixture["snapshot"]

    def get_candidate_routes(self, start, end, mode):
        query = self.fixture["query"]
        if start != query["start"] or end != query["end"]:
            raise Problem(422, "fixture", "Use the saved endpoints for this demo.")
        if self.scenario == "quota":
            raise HTTPError("synthetic", 429, "Simulated quota", {}, None)
        if self.scenario == "no_routes":
            return []
        routes = []
        for route in self.fixture["routes"]:
            duration = self.fixture["demo_durations_s"][mode][route["route_id"]]
            coords = route["geometry"]["coordinates"]
            # Equal shares are mock segment data, never a distance measurement.
            count = len(coords) - 1
            segments = [
                dict(midpoint=[(a + b) / 2 for a, b in zip(start_xy, end_xy)],
                     length_m=route["distance_m"] / count, duration_s=duration / count,
                     road_class="unknown")
                for start_xy, end_xy in zip(coords, coords[1:])
            ]
            routes.append(dict(route, duration_s=duration, segments=segments))
        return routes[:1] if self.scenario == "single" else routes

    def candidates(self, start, end, mode):
        return provider(self.get_candidate_routes, start, end, mode)

    def get_round_trip_candidates(self, start, mode, target_distance_m, *, loop_seed=None):
        if self.scenario == "quota":
            raise HTTPError("synthetic", 429, "Simulated quota", {}, None)
        if self.scenario == "no_routes":
            return []
        speed_m_s = {"walk": 1.39, "run": 8.0 / 3.6, "cycle": 4.17}[mode]
        lon0, lat0 = float(start[0]), float(start[1])
        m_per_deg_lat = 111_195.0
        m_per_deg_lon = m_per_deg_lat * math.cos(math.radians(lat0))
        bearing_shift = (int(loop_seed) * 37) % 360 if loop_seed is not None else 0
        id_prefix = f"loop-{int(loop_seed)}-" if loop_seed is not None else "loop-"
        specs = (
            (f"{id_prefix}ne", 1.00, math.radians((45 + bearing_shift) % 360)),
            (f"{id_prefix}nw", 1.08, math.radians((135 + bearing_shift) % 360)),
            (f"{id_prefix}s", 1.18, math.radians((270 + bearing_shift) % 360)),
        )
        routes = []
        for route_id, scale, bearing in specs:
            distance_m = round(float(target_distance_m) * scale, 1)
            duration_s = round(distance_m / speed_m_s, 1)
            # Four-edge diamond loop starting and ending at `start`.
            radius_m = distance_m / (4.0 * math.sqrt(2.0))
            coords = [[lon0, lat0]]
            for offset in (-math.pi / 4.0, 0.0, math.pi / 4.0):
                angle = bearing + offset
                r = radius_m * (2.0 if offset == 0.0 else math.sqrt(2.0))
                coords.append([
                    round(lon0 + (r * math.cos(angle)) / m_per_deg_lon, 6),
                    round(lat0 + (r * math.sin(angle)) / m_per_deg_lat, 6),
                ])
            coords.append([lon0, lat0])
            count = len(coords) - 1
            segments = [
                dict(midpoint=[(a + b) / 2 for a, b in zip(start_xy, end_xy)],
                     length_m=distance_m / count, duration_s=duration_s / count,
                     road_class="unknown")
                for start_xy, end_xy in zip(coords, coords[1:])
            ]
            route = dict(route_id=route_id, geometry=dict(type="LineString", coordinates=coords),
                         distance_m=distance_m, duration_s=duration_s, segments=segments)
            if mode == "run":
                route["run_speed_km_h"] = 8.0
            routes.append(route)
        within_cap = [r for r in routes if r["distance_m"] <= 10000.0]
        if within_cap:
            routes = within_cap
        return routes[:1] if self.scenario == "single" else routes

    def round_trip_candidates(self, start, mode, target_distance_m, *, loop_seed=None):
        return provider(self.get_round_trip_candidates, start, mode, target_distance_m, loop_seed=loop_seed)

    def score_route(self, route, departure_utc, mode, snapshot):
        rid = route["route_id"]
        if self.scenario == "unavailable" or (
                self.scenario == "partial" and (rid == "r2" or rid.endswith("-nw"))):
            return dict(dose_ug=None, mean_pm25_ug_m3=None, nearest_station_m=None,
                        max_nearest_station_m=None, quality="unavailable",
                        notes=["Synthetic coverage gap"])
        start = datetime.fromisoformat(snapshot["anchor_utc"].replace("Z", "+00:00"))
        departure = datetime.fromisoformat(departure_utc.replace("Z", "+00:00"))
        hours = (departure - start).total_seconds() / 3600
        if rid.startswith("loop-"):
            suffix = rid.rsplit("-", 1)[-1]
            base_mean = {"ne": 122, "nw": 94, "s": 106}.get(suffix, 110)
        else:
            base_mean = self.fixture["demo_mean_pm25"][rid]
        mean = base_mean - hours * 5
        rate = snapshot["assumptions"][mode]["breathing_rate_l_min"]
        seconds = sum(segment["duration_s"] for segment in route["segments"])
        return dict(mean_pm25_ug_m3=mean, dose_ug=round(mean * seconds * rate / 60000, 2),
                    nearest_station_m=1200, max_nearest_station_m=1500,
                    quality="limited", notes=["Synthetic UI placeholder"])

    rank_candidates = staticmethod(rank_saved)

    # Match the public adapter surface used for live and recorded comparisons.
    fetch = fetch_snapshot
    score = score_route
    rank = rank_candidates
