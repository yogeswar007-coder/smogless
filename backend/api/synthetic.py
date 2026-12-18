"""Deterministic, explicitly synthetic stand-ins for the team integration points."""
import hashlib
import json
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

    def score_route(self, route, departure_utc, mode, snapshot):
        if self.scenario == "unavailable" or (
                self.scenario == "partial" and route["route_id"] == "r2"):
            return dict(dose_ug=None, mean_pm25_ug_m3=None, nearest_station_m=None,
                        max_nearest_station_m=None, quality="unavailable",
                        notes=["Synthetic coverage gap"])
        start = datetime.fromisoformat(snapshot["anchor_utc"].replace("Z", "+00:00"))
        departure = datetime.fromisoformat(departure_utc.replace("Z", "+00:00"))
        hours = (departure - start).total_seconds() / 3600
        mean = self.fixture["demo_mean_pm25"][route["route_id"]] - hours * 5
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
