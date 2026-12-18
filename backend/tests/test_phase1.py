"""Local contract checks. These run without provider modules or credentials."""
import json
import unittest
from unittest.mock import patch

from api import adapters, service
from api.cache import Cache, route_key
from api.http import handler
from api.synthetic import SyntheticAdapters
from local import DOCS


def request(path, body=None):
    method = "GET" if body is None else "POST"
    event = {"requestContext": {"http": {"method": method}}, "rawPath": path,
             "body": json.dumps(body)}
    result = handler(event)
    return result["statusCode"], json.loads(result["body"])


class PhaseOne(unittest.TestCase):
    def setUp(self):
        self.cache = Cache()
        service_patch = patch.object(service, "cache", self.cache)
        service_patch.start()
        self.addCleanup(service_patch.stop)
        self.trip = json.loads((service.FIXTURES / "request.json").read_text())

    def test_health_separates_live_readiness(self):
        with patch.object(adapters, "fetch") as provider:
            status, health = request("/health")
            self.assertEqual(status, 200)
            self.assertEqual(health["checks"], dict(cache="ok", synthetic="ok", live_snapshot="missing"))
            snapshot = service.load(self.trip, {})["snapshot"]
            snapshot.update(data_mode="live")
            fetched = service.utc(snapshot["fetched_at_utc"]).timestamp()
            self.cache.publish(snapshot, fetched)
            for age, state in [(0, "fresh"), (7201, "stale")]:
                with patch("time.time", return_value=fetched + age):
                    status, health = request("/health")
                    self.assertEqual(status, 200)
                    self.assertEqual(health["checks"]["live_snapshot"], state)
            provider.assert_not_called()

    def test_health_failure_does_not_leak_exception(self):
        with patch.object(self.cache, "read", side_effect=RuntimeError("secret test detail")):
            status, health = request("/health")
            self.assertEqual(status, 503)
            self.assertEqual(health["checks"]["cache"], "unavailable")
            self.assertNotIn("secret", json.dumps(health))
        with patch("pathlib.Path.read_text", return_value="bad JSON"):
            status, health = request("/health")
            self.assertEqual(status, 503)
            self.assertEqual(health["checks"]["synthetic"], "invalid")

    def test_comparison_uses_normalized_segments_and_cache(self):
        first, second = {}, {}
        service.compare(self.trip, first)
        service.compare(self.trip, second)
        self.assertFalse(first["cache_hit"])
        self.assertTrue(second["cache_hit"])
        live_key = route_key(self.trip["start"], self.trip["end"], self.trip["mode"])
        self.assertIsNone(self.cache.read(live_key))
        self.assertIsNone(self.cache.read("LATEST#pilot"))
        key, = self.cache.items
        for r in self.cache.read(key):
            self.assertAlmostEqual(sum(seg["duration_s"] for seg in r["segments"]), r["duration_s"])
            self.assertAlmostEqual(sum(seg["length_m"] for seg in r["segments"]), r["distance_m"])
        status, data = request("/v1/compare", dict(self.trip, scenario="single"))
        self.assertEqual(status, 200)
        self.assertEqual(len(data["routes"]), 1)
        self.assertNotIn("segments", data["routes"][0])
        self.assertIsNone(data["options"][0]["reduction_pct"])

    def test_missing_scores(self):
        for scenario in ("partial", "unavailable"):
            status, data = request("/v1/compare", dict(self.trip, scenario=scenario))
            self.assertEqual(status, 200)
            self.assertEqual(data["data_mode"], "synthetic")
            self.assertEqual(len(data["options"]), 8)
            for option in data["options"]:
                self.assertTrue(option["incomplete"])
                self.assertIsNone(option["scores"][1]["dose_ug"])
                self.assertEqual(option["lowest_dose_route_id"], "r1" if scenario == "partial" else None)
                self.assertIsNone(option["reduction_pct"])
                self.assertIsNone(option["detour_s"])

    def test_errors_and_isolation(self):
        for mode, scenario, expected, code in [
            ("synthetic", "quota", 429, "quota"), ("synthetic", "no_routes", 422, "no_routes"),
            ("synthetic", "typo", 400, "scenario"), ("live", "single", 400, "scenario"),
            ("recorded", "partial", 400, "scenario")
        ]:
            status, data = request("/v1/compare", dict(self.trip, data_mode=mode, scenario=scenario))
            self.assertEqual((status, data["error"]["code"]), (expected, code))
        self.assertFalse(self.cache.items)

    def test_documented_request_is_executable(self):
        document = json.loads((DOCS / "openapi.json").read_text())
        schema = document["components"]["schemas"]["Trip"]
        self.assertEqual(schema["properties"]["scenario"]["enum"], list(SyntheticAdapters.SCENARIOS))
        post = document["paths"]["/v1/compare"]["post"]
        sample = post["requestBody"]["content"]["application/json"]["example"]
        self.assertEqual(sample, dict(self.trip, scenario="standard"))
        self.assertEqual(request("/v1/compare", sample)[0], 200)
