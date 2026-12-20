import json
import unittest
from datetime import timedelta
from unittest.mock import patch
from urllib.error import HTTPError

from api import adapters, service, ingest_handler, replays
from api.synthetic import SyntheticAdapters
from api.cache import Cache
from api.http import handler


def fixture(name):
    return json.loads((service.FIXTURES / (name + ".json")).read_text())


class Integration(unittest.TestCase):
    def setUp(self):
        self.q = fixture("request")
        self.bundle = fixture("synthetic")
        self.snapshot = self.bundle["snapshot"]
        self.snapshot["data_mode"] = "live"
        self.now = service.utc(self.snapshot["fetched_at_utc"]).timestamp()
        self.cache = Cache()
        for mock in (patch("time.time", return_value=self.now),
                     patch.object(service, "cache", self.cache),
                     patch.object(ingest_handler, "cache", self.cache)):
            mock.start()
            self.addCleanup(mock.stop)

    def call(self, expected=200, **changes):
        event = dict(requestContext={"http":{"method":"POST"}}, rawPath="/v1/compare",
                     body=json.dumps(dict(self.q, **changes)))
        response = handler(event)
        self.assertEqual(response["statusCode"], expected, response)
        return json.loads(response["body"])

    def test_contract(self):
        result = self.call()
        saved = fixture("compare")
        for key in ("request_id", "generated_at_utc"):
            result.pop(key)
            saved.pop(key)
        self.assertEqual(result, saved)
        self.assertEqual(len(result["options"]), 8)
        self.assertEqual(result["options"][-1]["departure_utc"], "2026-12-18T04:00:00Z")
        self.call(400, start_time_local="24:00")
        self.call(422, start_time_local="14:00")

    def test_arrival_plans_use_existing_scores(self):
        from routing.rank import recommend_by_arrival_deadline

        result = self.call(include_arrival_plans=True)
        plans = result["arrival_plans"]
        self.assertEqual(plans[0]["arrival_deadline_utc"], result["options"][0]["departure_utc"])
        self.assertEqual(plans[0]["reason"], "no_feasible_departure")
        for plan in plans:
            self.assertEqual(plan, recommend_by_arrival_deadline(result["routes"], result["options"],
                                                                 plan["arrival_deadline_utc"]))
        for left, right in zip(plans, plans[1:]):
            self.assertEqual(service.utc(right["arrival_deadline_utc"]) - service.utc(left["arrival_deadline_utc"]), timedelta(minutes=15))
        self.assertEqual(plans[-1]["feasible_count"], len(result["routes"]) * len(result["options"]))
        self.assertIsNotNone(plans[-1]["recommended"])
        self.assertEqual(self.call(400, include_arrival_plans="true")["error"]["code"], "arrival_plans")

    def test_bad_input(self):
        for status, changes in [(400, dict(start=[True, 28])), (422, dict(end=self.q["start"])),
                                (422, dict(mode="drive")), (422, dict(start=[0, 0])),
                                (400, dict(date_local="today")), (422, dict(date_local="2025-01-01")),
                                (400, dict(data_mode="recorded", replay_id="../x")),
                                (422, dict(data_mode="recorded", replay_id="missing"))]:
            self.assertIn("error", self.call(status, **changes))

    def test_no_fallback(self):
        self.call(503, data_mode="live")
        self.cache.publish(self.snapshot, self.now)
        with patch("time.time", return_value=self.now + 7201):
            self.assertEqual(self.call(503, data_mode="live")["error"]["code"], "stale")

    def test_ingestion(self):
        with patch.object(adapters, "fetch", return_value=self.snapshot):
            ingest_handler.handler({})
            ingest_handler.handler({})
            self.snapshot["stations"][0]["unit"] = "ppm"
            with self.assertRaises(RuntimeError):
                ingest_handler.handler({})
        self.cache.publish(dict(self.snapshot, snapshot_id="older"), self.now-1)
        self.assertEqual(service.load({}, {})["snapshot"]["stations"][0]["pm25_ug_m3"], 125)
        with self.assertRaises(ValueError):
            self.cache.publish(self.snapshot, self.now)

    def test_short_refresh(self):
        self.cache.publish(self.snapshot, self.now)
        short = dict(self.snapshot, snapshot_id="short", hourly_curve=self.snapshot["hourly_curve"][:2])
        with patch.object(adapters, "fetch", return_value=short):
            with self.assertRaises(RuntimeError):
                ingest_handler.handler({})
        self.assertEqual(self.cache.read("LATEST#pilot"), "SNAPSHOT#fixture-001")

    def test_elapsed_live_morning_rejected_before_routing(self):
        first = service.utc(self.snapshot["anchor_utc"])
        self.snapshot.update(anchor_utc=service.iso(first + timedelta(hours=1)),
                             fetched_at_utc=service.iso(first + timedelta(hours=1, minutes=10)),
                             hourly_curve=[{"time_utc": service.iso(first + timedelta(hours=i)),
                                            "pm25_ug_m3": 100} for i in range(30)])
        now = service.utc(self.snapshot["fetched_at_utc"]).timestamp()
        with patch("time.time", return_value=now), patch.object(adapters, "candidates") as provider:
            self.cache.publish(self.snapshot, service.validate_snapshot(self.snapshot, "live"))
            self.assertEqual(self.call(422, data_mode="live")["error"]["code"], "coverage")
            provider.assert_not_called()

    def test_recorded_dispatch_with_mock_data(self):
        self.snapshot["data_mode"] = "recorded"
        query = self.bundle["query"]
        mock = SyntheticAdapters(self.bundle, "standard")
        recorded = dict(query=query, snapshot=self.snapshot,
                        routes=mock.candidates(**query), route_provenance="Unit test",
                        manifest=dict(replay_id="test", date_local=self.q["date_local"],
                                      snapshot_id=self.snapshot["snapshot_id"], source="Unit test",
                                      license="Test", forecast_issued_at_utc=self.snapshot["anchor_utc"]))
        with patch("pathlib.Path.is_file", return_value=True), \
             patch.object(replays, "read", return_value=recorded), \
             patch.object(adapters, "candidates") as provider, \
             patch.object(adapters, "score", return_value=dict(dose_ug=0, quality="limited")), \
             patch.object(adapters, "rank", return_value=dict(fastest_route_id="r1", lowest_dose_route_id="r1")):
            result = self.call(data_mode="recorded", replay_id="test")
            self.assertEqual(result["data_mode"], "recorded")
            self.assertIsNone(result["options"][0]["reduction_pct"])
            provider.assert_not_called()

    def test_live_cache_and_unavailable(self):
        self.cache.publish(self.snapshot, self.now)
        with patch.object(adapters, "candidates", return_value=self.bundle["routes"][:1]) as provider, \
             patch.object(adapters, "score", return_value=dict(dose_ug=None, quality="unavailable")) as score, \
             patch.object(adapters, "rank", return_value=dict(fastest_route_id="r1", lowest_dose_route_id=None)):
            for _ in range(2):
                opt = self.call(data_mode="live")["options"][0]
                self.assertIsNone(opt["reduction_pct"])
                self.assertIsNone(opt["lowest_dose_route_id"])
            self.assertEqual(provider.call_count, 1)
            self.assertEqual(score.call_count, 16)
            self.call(data_mode="live", mode="walk")
            self.call(data_mode="live", start=[77.211,28.61])
            self.assertEqual(provider.call_count, 3)
            with patch("time.time", return_value=self.now+3601):
                self.call(data_mode="live")
            self.assertEqual(provider.call_count, 4)

    def test_provider_errors(self):
        self.cache.publish(self.snapshot, self.now)
        with patch.object(adapters, "candidates", return_value=[]):
            self.call(422, data_mode="live")
        for error, status, attempts in [(TimeoutError(), 502, 2),
                (HTTPError("url",429,"quota",{},None),429,1)]:
            with patch("time.sleep"), patch("builtins.print") as log:
                from unittest.mock import Mock
                fn = Mock(side_effect=error)
                with patch.object(adapters, "candidates", side_effect=lambda *args: adapters.provider(fn)):
                    self.call(status, data_mode="live")
                self.assertEqual(fn.call_count, attempts)
                self.assertNotIn("77.21", str(log.call_args))
