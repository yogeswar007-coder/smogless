import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from api import service, adapters
from api.local_cache import LocalCache


class LocalStorage(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(dir=service.FIXTURES.parents[1])
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "api.sqlite3"

    def test_order_and_immutability_across_instances(self):
        writer = LocalCache(self.path)
        snapshot = {"snapshot_id": "current", "payload": [1]}
        writer.publish(snapshot, 50)
        writer.publish(snapshot, 50)
        reader = LocalCache(self.path)
        reader.publish({"snapshot_id": "older"}, 49)
        with self.assertRaises(ValueError):
            reader.publish(dict(snapshot, payload=[2]), 51)
        self.assertEqual(writer.read("LATEST#pilot"), "SNAPSHOT#current")
        self.assertEqual(reader.read("SNAPSHOT#current"), snapshot)
        writer.publish({"snapshot_id": "new"}, 52)
        self.assertEqual(reader.read("LATEST#pilot"), "SNAPSHOT#new")

    def test_expiry_and_provider_reuse(self):
        bundle = json.loads((service.FIXTURES / "synthetic.json").read_text())
        routes = bundle["routes"]
        trip = bundle["query"]
        live = {"snapshot": {"data_mode": "live"}}
        with patch.object(adapters, "candidates", return_value=routes) as provider:
            for at, hit in [(100, False), (101, True), (3700, False)]:
                with patch("time.time", return_value=at), patch.object(service, "cache", LocalCache(self.path)):
                    log = {}
                    self.assertEqual(service.routes_for(live, **trip, log=log)[0], routes)
                    self.assertEqual(log["cache_hit"], hit)
            self.assertEqual(provider.call_count, 2)

    def test_failed_refresh_preserves_last_good_snapshot(self):
        from api import ingest_handler
        snapshot = json.loads((service.FIXTURES / "synthetic.json").read_text())["snapshot"]
        snapshot.update(data_mode="live")
        now = service.utc(snapshot["fetched_at_utc"]).timestamp()
        with patch("time.time", return_value=now), patch.object(ingest_handler, "cache", LocalCache(self.path)):
            with patch.object(adapters, "fetch", return_value=snapshot):
                ingest_handler.handler({})
            with patch.object(adapters, "fetch", return_value=dict(snapshot, stations=[])):
                with self.assertRaises(RuntimeError):
                    ingest_handler.handler({})
            with patch.object(service, "cache", LocalCache(self.path)):
                self.assertEqual(service.load({}, {})["snapshot"], snapshot)


class Demo(unittest.TestCase):
    def test_modes(self):
        request = json.loads((service.FIXTURES / "request.json").read_text())
        durations = []
        with patch.object(adapters, "candidates") as provider, patch.object(adapters, "score") as score:
            for mode in ("cycle", "run", "walk"):
                result = service.compare(dict(request, mode=mode), {})
                self.assertEqual(result["data_mode"], "synthetic")
                self.assertEqual(len(result["options"]), 8)
                self.assertEqual(len(result["routes"]), 2)
                self.assertIn("Synthetic", result["warnings"][0])
                durations.append(result["routes"][0]["duration_s"])
            provider.assert_not_called()
            score.assert_not_called()
        self.assertTrue(durations[0] < durations[1] < durations[2])

    def test_fixture_cannot_be_relabelled_as_another_trip(self):
        request = json.loads((service.FIXTURES / "request.json").read_text())
        with self.assertRaises(adapters.Problem) as error:
            service.compare(dict(request, start=request["end"], end=request["start"]), {})
        self.assertEqual(error.exception.status, 422)
