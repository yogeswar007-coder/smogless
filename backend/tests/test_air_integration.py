"""Full M3 HTTP contract test using simulated routing and the real air scorer."""

import json
import unittest
from unittest.mock import patch

from air.assumptions import MODEL_VERSION, mode_assumptions
from api import adapters, service
from api.cache import Cache
from api.http import handler
from api.synthetic import SyntheticAdapters, rank_saved
from routing.segments import build_route


class AirApiIntegrationTests(unittest.TestCase):
    def test_real_scoring_on_all_departures_and_cached_route_candidates(self):
        fixture = json.loads((service.FIXTURES / "synthetic.json").read_text())
        # Explicitly simulated live ingestion and routing for the HTTP test.
        # All pollution inputs and path geometries in this test are synthetic.
        snapshot = dict(fixture["snapshot"], data_mode="live", model_version=MODEL_VERSION,
                        assumptions=mode_assumptions(), sources=["Synthetic integration test inputs"])
        cache = Cache()
        timestamp = service.utc(snapshot["fetched_at_utc"]).timestamp()
        query = dict(fixture["query"], data_mode="live", date_local="2026-12-18")
        event = {"requestContext": {"http": {"method": "POST"}}, "rawPath": "/v1/compare",
                 "body": json.dumps(query)}
        standin = SyntheticAdapters(fixture, "standard")
        candidates = [build_route(route["geometry"]["coordinates"], route["distance_m"],
                                  route["duration_s"], "run", "foot-walking", run_speed_kmh=8)
                      for route in standin.get_candidate_routes(query["start"], query["end"], query["mode"])]
        with patch("api.service.time.time", return_value=timestamp), patch.object(service, "cache", cache), \
                patch.object(adapters, "candidates", return_value=candidates) as router, \
                patch.object(adapters, "rank", side_effect=rank_saved):
            cache.publish(snapshot, service.validate_snapshot(snapshot, "live"))
            context = service.context({"data_mode": "live"}, {})
            first = handler(event)
            second = handler(event)
            later = handler(dict(event, body=json.dumps(dict(query, start_time_local="07:00"))))
        self.assertEqual(first["statusCode"], 200)
        self.assertEqual({m["mode"]: m["breathing_rate_l_min"] for m in context["modes"]},
                         {"walk": 20, "run": 50, "cycle": 40})
        self.assertEqual(len(context["air_map"]["cells"]), 144)
        self.assertEqual(context["air_map"]["hours"][0]["factor"], 1)
        self.assertTrue(any(c["pm25_ug_m3"] is not None for c in context["air_map"]["cells"]))
        self.assertEqual(second["statusCode"], 200)
        self.assertEqual(later["statusCode"], 200)
        self.assertEqual(json.loads(later["body"])["options"][0]["departure_utc"], "2026-12-18T01:30:00Z")
        self.assertEqual(first["headers"]["X-Route-Cache"], "MISS")
        self.assertEqual(second["headers"]["X-Route-Cache"], "HIT")
        self.assertEqual(router.call_count, 1)
        body = json.loads(first["body"])
        self.assertEqual(body["model_version"], MODEL_VERSION)
        self.assertEqual(len(body["routes"]), 2)
        self.assertEqual(len(body["options"]), 8)
        self.assertEqual(body["assumptions"]["breathing_rate_l_min"], 50)
        # M2's running pace is passed on so the frontend can state it.
        self.assertEqual(body["assumptions"]["run_speed_km_h"], 8.0)
        routes = {route["route_id"]: route for route in candidates}
        for option in body["options"]:
            for score in option["scores"]:
                expected = adapters.score(routes[score["route_id"]], option["departure_utc"], query["mode"], snapshot)
                self.assertIsNotNone(score["dose_ug"])
                self.assertEqual(score["dose_ug"], expected["dose_ug"])
        self.assertEqual(body["options"], json.loads(second["body"])["options"])
