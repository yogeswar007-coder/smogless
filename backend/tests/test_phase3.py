"""Local rate limits, metrics, privacy and failure recovery without network calls."""
import json
import os
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from urllib.error import HTTPError

from api import service
from api.cache import Cache
from api.http import handler
from api.monitoring import Monitor
from api.synthetic import SyntheticAdapters


class PhaseThree(unittest.TestCase):
    def setUp(self):
        self.now = 0
        self.monitor = Monitor(rate=0.5, burst=2, clock=lambda: self.now)
        self.trip = json.loads((service.FIXTURES / "request.json").read_text())
        mock = patch.object(service, "cache", Cache())
        mock.start()
        self.addCleanup(mock.stop)

    def call(self, path="/v1/compare", method="POST", **changes):
        event = {"rawPath": path, "requestContext": {"http": {"method": method}},
                 "headers": {"origin": "http://localhost:5173"},
                 "queryStringParameters": {"data_mode": "synthetic"},
                 "body": json.dumps(dict(self.trip, **changes))}
        with patch("builtins.print") as printed:
            response = handler(event, monitor=self.monitor)
        self.log = json.loads(printed.call_args.args[0])
        if response["body"]:
            data = json.loads(response["body"])
            self.assertEqual(data["request_id"], self.log["request_id"])
            response["json"] = data
        return response

    def test_shared_budget_preflight_and_refill(self):
        self.assertEqual(self.call()["statusCode"], 200)
        self.assertEqual(self.call("/v1/context", "GET")["statusCode"], 200)
        for path, method, status in [("/v1/compare", "OPTIONS", 204), ("/health", "GET", 200),
                                     ("/metrics", "GET", 200), ("/no-such-path", "GET", 404)]:
            self.assertEqual(self.call(path, method)["statusCode"], status)
        with patch.dict(os.environ, ALLOWED_ORIGIN="http://localhost:5173"), \
                patch("api.replays.catalog") as catalog:
            blocked = self.call("/v1/replays", "GET")
            catalog.assert_not_called()
        self.assertEqual(blocked["statusCode"], 429)
        self.assertEqual(blocked["json"]["error"]["code"], "rate_limited")
        self.assertEqual(blocked["headers"]["Retry-After"], "2")
        self.assertEqual(blocked["headers"]["access-control-expose-headers"], "Retry-After, X-Request-ID, X-Route-Cache")
        self.assertEqual(blocked["headers"]["access-control-allow-origin"], "http://localhost:5173")
        self.now = 1.75
        self.assertEqual(self.call()["headers"]["Retry-After"], "1")
        self.now = 2
        self.assertEqual(self.call()["headers"]["X-Route-Cache"], "HIT")
        stats = self.call("/metrics", "GET")["json"]
        self.assertEqual(stats["requests"], 5)
        self.assertEqual(stats["statuses"], {"200": 3, "429": 2})
        self.assertEqual(stats["counts"]["rate_limited"], 2)
        self.assertEqual(stats["latency"]["compare"]["samples"], 2)
        self.assertIsNone(stats["latency"]["replays"]["p95_ms"])

    def test_atomic_burst_and_capacity_after_idle(self):
        self.now = 100
        gate = threading.Barrier(12)
        def consume(_):
            gate.wait(timeout=5)
            delay = self.monitor.retry_after()
            self.monitor.record("compare", 429 if delay else 200, 1, {})
            return delay
        with ThreadPoolExecutor(max_workers=12) as pool:
            self.assertEqual(list(pool.map(consume, range(12))).count(0), 2)
        self.assertEqual(self.monitor.snapshot()["statuses"], {"200": 2, "429": 10})

    def test_invalid_config_and_disabled_limit(self):
        for rate, burst in [(-1, 1), (float("inf"), 1), (float("nan"), 1), (0, 0)]:
            with self.assertRaises(ValueError):
                Monitor(rate, burst)
        monitor = Monitor(rate=0, burst=1)
        self.assertFalse(any(monitor.retry_after() for _ in range(100)))

    def test_bounded_latency_window_excludes_failures(self):
        for elapsed in range(1, 301):
            self.monitor.record("compare", 200, elapsed, {})
        self.monitor.record("compare", 502, 5000, {})
        stats = self.monitor.snapshot()
        self.assertEqual(stats["requests"], 301)
        self.assertEqual(stats["latency"]["compare"],
                         {"samples": 256, "p50_ms": 172, "p95_ms": 288})

    def test_provider_quota_is_distinct_from_throttling(self):
        quota = self.call(scenario="quota")
        self.assertEqual(quota["statusCode"], 429)
        self.assertEqual(quota["json"]["error"]["code"], "quota")
        self.assertNotIn("Retry-After", quota["headers"])
        self.assertEqual(self.call()["statusCode"], 200)
        self.assertEqual(self.call()["statusCode"], 429)
        counts = self.monitor.snapshot()["counts"]
        self.assertEqual(counts["provider_quota"], 1)
        self.assertEqual(counts["rate_limited"], 1)
        self.assertEqual(counts["cache_misses"], 2)

    def test_retry_failure_then_success_without_poisoning_cache(self):
        error = HTTPError("private-url", 503, "private-detail", {}, None)
        with patch("api.adapters.time.sleep") as sleep, patch.object(
                SyntheticAdapters, "get_candidate_routes", side_effect=error) as provider:
            failure = self.call()
            self.assertEqual(provider.call_count, 2)
            sleep.assert_called_once_with(0.25)
        self.assertEqual(failure["statusCode"], 502)
        self.assertEqual(self.monitor.snapshot()["counts"]["provider_failures"], 1)
        self.assertNotIn("private", str((failure, self.log)))
        self.assertFalse(service.cache.items)
        self.assertEqual(self.call()["headers"]["X-Route-Cache"], "MISS")

    def test_scoring_failure_recovers_using_valid_candidates(self):
        with patch.object(SyntheticAdapters, "score", side_effect=RuntimeError("private-detail")):
            failure = self.call()
        self.assertEqual(failure["statusCode"], 502)
        self.assertNotIn("private", str((failure, self.log)))
        result = self.call(sensitive_field="private-detail")
        self.assertEqual(result["headers"]["X-Route-Cache"], "HIT")
        self.assertEqual(self.log["route_count"], 2)
        self.assertEqual(self.log["incomplete_slots"], 0)
        self.assertEqual(self.log["data_mode"], "synthetic")
        self.assertEqual(self.log["mode"], "run")
        self.assertNotIn("77.21", str(self.log))
        self.assertNotIn("private", str(self.log))
        self.assertEqual(self.monitor.snapshot()["counts"]["cache_hits"], 1)

    def test_untrusted_fields_never_become_labels(self):
        for path, method in [("/private-location", "GET"), ("/v1/compare", "POST")]:
            self.call(path, method, mode="private-token")
            self.assertNotIn("private", str(self.log))
        stats = self.call("/metrics", "GET")["json"]
        self.assertNotIn("private", str(stats))
        self.assertEqual(list(stats["latency"]), ["compare"])

    def test_cache_repair_count_and_incomplete_slots(self):
        self.call(scenario="partial")
        key, = service.cache.items
        service.cache.write(key, [])
        self.assertEqual(self.call(scenario="partial")["statusCode"], 200)
        self.assertEqual(self.log["incomplete_slots"], 8)
        self.assertEqual(self.monitor.snapshot()["counts"]["cache_repairs"], 1)

    def test_metrics_are_local_only(self):
        event = {"rawPath": "/metrics", "requestContext": {"http": {"method": "GET"}}}
        self.assertEqual(handler(event)["statusCode"], 404)

    def test_multiple_cors_origins_and_request_id(self):
        event = {"rawPath": "/v1/context", "requestContext": {"http": {"method": "GET"}},
                 "queryStringParameters": {"data_mode": "synthetic"}}
        with patch.dict(os.environ, {"ALLOWED_ORIGIN": "http://localhost:5173, https://demo.amplifyapp.com"}):
            for origin in ("http://localhost:5173", "https://demo.amplifyapp.com", "https://other.example"):
                response = handler(dict(event, headers={"origin": origin}))
                self.assertEqual(response["statusCode"], 200)
                self.assertEqual(response["headers"]["X-Request-ID"], json.loads(response["body"])["request_id"])
                if origin == "https://other.example":
                    self.assertNotIn("access-control-allow-origin", response["headers"])
                else:
                    self.assertEqual(response["headers"]["access-control-allow-origin"], origin)
