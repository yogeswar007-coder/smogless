"""Exercise local refresh, cache and replay behavior with isolated test data."""
import json
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from api import adapters, replays, service
from api.http import handler
from api.local_cache import LocalCache
from api.scheduler import Scheduler
from api.synthetic import SyntheticAdapters


class PhaseTwo(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=service.FIXTURES.parents[1])
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.cache = LocalCache(self.folder / "test.sqlite")
        self.demo = json.loads((service.FIXTURES / "synthetic.json").read_text())
        self.query = json.loads((service.FIXTURES / "request.json").read_text())
        self.scheduler = Scheduler("synthetic", 60)
        for mock in (patch.object(service, "cache", self.cache),
                     patch.object(service, "scheduler", self.scheduler)):
            mock.start()
            self.addCleanup(mock.stop)
        self.scheduler.tick()

    def test_refresh_fallback_and_recovery(self):
        first = self.scheduler.status["last_success_utc"]
        self.assertIsNotNone(first)
        with patch("pathlib.Path.read_text", return_value="{}"):
            self.scheduler.tick()
            self.assertEqual(service.health()["scheduler"]["state"], "failed")
            result = service.compare(self.query, {})
            self.assertIn("Refresh failed", " ".join(result["warnings"]))
            self.assertEqual(result["fetched_at_utc"], self.demo["snapshot"]["fetched_at_utc"])
            self.assertEqual(self.scheduler.status["last_success_utc"], first)
        self.assertIsNone(self.cache.read("LATEST#pilot"))
        self.scheduler.tick()
        self.assertEqual(self.scheduler.status["failures"], 0)
        self.assertEqual(len(service.context(self.query, {})["warnings"]), 1)

    def test_worker_runs_and_stops(self):
        worker = Scheduler("synthetic", 1)
        event = threading.Event()
        original = worker.tick
        def tick():
            original()
            if threading.current_thread() == worker.thread:
                event.set()
        worker.tick = tick
        worker.start()
        try:
            self.assertTrue(event.wait(4))
        finally:
            worker.stop()
        self.assertFalse(worker.thread.is_alive())

    def test_live_failure_stays_separate_and_expires(self):
        worker = Scheduler("live", 3600)
        snapshot = dict(self.demo["snapshot"], data_mode="live")
        now = service.utc(snapshot["fetched_at_utc"]).timestamp()
        with patch("time.time", return_value=now), patch.object(
                adapters, "fetch", side_effect=[snapshot, RuntimeError("sensitive")]):
            worker.tick()
            worker.tick()
            self.assertNotIn("sensitive", str(worker.status))
            self.assertEqual(worker.status["failures"], 1)
            self.assertEqual(service.context({}, {})["data_mode"], "live")
        with patch("time.time", return_value=now + 7201), self.assertRaises(adapters.Problem) as error:
            service.context({}, {})
        self.assertEqual(error.exception.code, "stale")

    def test_concurrent_cache_miss_and_corrupt_entry(self):
        barrier = threading.Barrier(6)
        def compare(_):
            log = {}
            barrier.wait(timeout=5)
            service.compare(self.query, log)
            return log["cache_hit"]
        with ThreadPoolExecutor(max_workers=6) as pool:
            self.assertEqual(list(pool.map(compare, range(6))).count(False), 1)
        demo = SyntheticAdapters(self.demo, "standard")
        key = demo.cache_prefix + service.route_key(**self.demo["query"])
        self.cache.write(key, [{"bad": True}], expires=9999999999)
        log = {}
        service.compare(self.query, log)
        self.assertTrue(log["cache_repair"])
        self.assertEqual(self.cache.read(key)[0]["route_id"], "r1")

    def test_route_capacity_keeps_snapshots(self):
        self.cache.MAX_ROUTES = 2
        for i in range(3):
            self.cache.write("ROUTE#" + str(i), [i], expires=9999999999)
        self.assertIsNone(self.cache.read("ROUTE#0"))
        self.assertEqual(self.cache.read("ROUTE#2"), [2])
        self.assertIsNotNone(self.cache.read(Scheduler.DEMO_KEY))

    def bundle(self):
        # Fabricated test inputs only. This temporary bundle never ships as a real recording.
        q = self.demo["query"]
        snapshot = dict(self.demo["snapshot"], data_mode="recorded", sources=["Unit test"])
        return dict(query=q, snapshot=snapshot, route_provenance="Test only",
                    routes=SyntheticAdapters(self.demo, "standard").candidates(**q),
                    options=service.compare(self.query, {})["options"],
                    manifest=dict(replay_id="test", snapshot_id=snapshot["snapshot_id"],
                                  source="Test only", license="Unit test",
                                  forecast_issued_at_utc=snapshot["anchor_utc"],
                                  date_local=self.query["date_local"]))

    def save(self, bundle):
        src = self.folder / "input.json"
        src.write_text(json.dumps(bundle))
        return replays.import_bundle(src)

    def test_import_catalog_offline_and_duplicate_protection(self):
        bundle = self.bundle()
        self.assertEqual(self.save(bundle), "test")
        with self.assertRaises(FileExistsError):
            self.save(bundle)
        response = handler({"rawPath":"/v1/replays","requestContext":{"http":{"method":"GET"}}})
        item, = json.loads(response["body"])["items"]
        self.assertEqual(item["scoring"], "saved")
        with patch.object(adapters, "candidates") as provider, patch.object(adapters, "score") as score:
            result = service.compare(item["request"], {})
            self.assertEqual(result["options"], bundle["options"])
            self.assertEqual(result["replay"]["license"], "Unit test")
            self.assertEqual(service.context(item["request"], {})["data_mode"], "recorded")
            provider.assert_not_called()
            score.assert_not_called()
        for change in (dict(mode="cycle"), dict(date_local="2026-12-19")):
            with self.assertRaises(adapters.Problem):
                service.compare(dict(item["request"], **change), {})

    def test_broken_replay_skipped_and_direct_load_rejected(self):
        self.save(self.bundle())
        bad = replays.directory() / "bad.json"
        bad.write_text("not json")
        self.assertEqual(replays.catalog()["rejected"], 1)
        self.assertEqual(len(replays.catalog()["items"]), 1)
        with self.assertRaises(adapters.Problem) as error:
            replays.get("bad")
        self.assertEqual(error.exception.status, 422)

    def test_bad_import_fails_before_publication(self):
        for mutate in (lambda b: b["manifest"].update(replay_id="../test"),
                       lambda b: b["snapshot"].update(data_mode="synthetic"),
                       lambda b: b["manifest"].update(license=""),
                       lambda b: b["routes"][0]["segments"][0].update(length_m=1),
                       lambda b: b["options"].pop(),
                       lambda b: b["options"][0]["scores"][0].update(dose_ug=-1)):
            data = self.bundle()
            mutate(data)
            with self.assertRaises(ValueError):
                self.save(data)
        self.assertFalse(replays.directory().exists())
