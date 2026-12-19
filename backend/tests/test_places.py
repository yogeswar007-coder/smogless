"""Unit and handler tests for Amazon Location Service place search (/v1/places)."""

from __future__ import annotations

import importlib.util
import json
import os
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import MagicMock, patch

from api import places, service
from api.adapters import Problem
from api.cache import Cache
from api.http import handler
from api.local_cache import LocalCache
from api.monitoring import Monitor


class FakeClientError(Exception):
    def __init__(self, code: str, message: str = "private-aws-detail"):
        super().__init__(message)
        self.response = {"Error": {"Code": code, "Message": message}}


FakeClientError.__name__ = "ClientError"


class FakeNoCredentialsError(Exception):
    pass


FakeNoCredentialsError.__name__ = "NoCredentialsError"


class FakeUnknownServiceError(Exception):
    pass


FakeUnknownServiceError.__name__ = "UnknownServiceError"


def _sample_aws_response() -> dict:
    return {
        "ResultItems": [
            {
                "PlaceId": "aq.place-1",
                "Title": "Khan Market",
                "Address": {"Label": "Khan Market, New Delhi, Delhi 110003, India"},
                "Position": [77.2265, 28.6001],
            },
            {
                # Duplicate ID should be dropped.
                "PlaceId": "aq.place-1",
                "Title": "Khan Market Duplicate",
                "Address": {"Label": "Duplicate"},
                "Position": [77.2265, 28.6001],
            },
            {
                # Missing Address.Label falls back to Title.
                "PlaceId": "aq.place-2",
                "Title": "Prithviraj Road",
                "Position": [77.221, 28.598],
            },
            {
                # Missing Position must be skipped.
                "PlaceId": "aq.place-no-pos",
                "Title": "No Position",
            },
            {
                # Bool coordinate or out-of-range coordinate must be skipped.
                "PlaceId": "aq.place-bad-coord",
                "Title": "Bad Coord",
                "Position": [True, 28.6],
            },
            {
                "PlaceId": "aq.place-oor",
                "Title": "Out Of Range",
                "Position": [181.0, 28.6],
            },
        ]
    }


class PlacesUnitTests(unittest.TestCase):
    def test_query_validation_and_bounds(self):
        self.assertEqual(places.validate_query({"q": "  Khan   Market  "}), "Khan Market")
        for bad in (None, {}, {"q": None}, {"q": 123}, {"q": ""}, {"q": "a"},
                    {"q": "   a   "}, {"q": "a" * 81}, {"q": "khan\nmarket"}):
            with self.assertRaises(Problem) as ctx:
                places.validate_query(bad)
            self.assertEqual(ctx.exception.status, 400)
        self.assertEqual(places.search_bounds(service.BOUNDS), [77.13, 28.53, 77.3, 28.7])

    def test_parse_filters_invalid_and_deduplicates(self):
        parsed = places.parse_search_text_response(_sample_aws_response())
        self.assertEqual(
            parsed,
            [
                {
                    "id": "aq.place-1",
                    "name": "Khan Market",
                    "address": "Khan Market, New Delhi, Delhi 110003, India",
                    "coord": [77.2265, 28.6001],
                },
                {
                    "id": "aq.place-2",
                    "name": "Prithviraj Road",
                    "address": "Prithviraj Road",
                    "coord": [77.221, 28.598],
                },
            ],
        )
        self.assertEqual(len(places.parse_search_text_response(_sample_aws_response(), max_results=1)), 1)
        self.assertEqual(places.parse_search_text_response({}), [])

    def test_disabled_by_default_locally_without_calling_aws(self):
        env = {k: v for k, v in os.environ.items() if k not in ("PLACES_ENABLED", "AWS_LAMBDA_FUNCTION_NAME")}
        with patch.dict(os.environ, env, clear=True), patch.object(places, "_create_client") as create:
            with self.assertRaises(Problem) as ctx:
                places.search_places({"q": "Khan Market"}, {}, bounds=service.BOUNDS)
            self.assertEqual(ctx.exception.status, 503)
            self.assertEqual(ctx.exception.code, "places_unavailable")
            create.assert_not_called()

    def test_is_enabled_flags(self):
        base = {k: v for k, v in os.environ.items() if k not in ("PLACES_ENABLED", "AWS_LAMBDA_FUNCTION_NAME")}
        with patch.dict(os.environ, base, clear=True):
            self.assertFalse(places.is_enabled())
        with patch.dict(os.environ, dict(base, PLACES_ENABLED="true"), clear=True):
            self.assertTrue(places.is_enabled())
        with patch.dict(os.environ, dict(base, AWS_LAMBDA_FUNCTION_NAME="fn"), clear=True):
            self.assertTrue(places.is_enabled())
        with patch.dict(os.environ, dict(base, AWS_LAMBDA_FUNCTION_NAME="fn", PLACES_ENABLED="false"), clear=True):
            self.assertFalse(places.is_enabled())

    def test_search_uses_filter_only_hashed_cache_and_privacy_logs(self):
        cache = Cache()
        client = MagicMock()
        client.search_text.return_value = _sample_aws_response()
        log1: dict = {}
        first = places.search_places(
            {"q": "  Secret Home Street 42  "},
            log1,
            cache=cache,
            bounds=service.BOUNDS,
            client=client,
        )
        self.assertEqual(len(first["places"]), 2)
        kwargs = client.search_text.call_args.kwargs
        self.assertEqual(kwargs["QueryText"], "Secret Home Street 42")
        self.assertEqual(kwargs["MaxResults"], places.DEFAULT_MAX_RESULTS)
        self.assertEqual(kwargs["Filter"], {"BoundingBox": [77.13, 28.53, 77.3, 28.7], "IncludeCountries": ["IND"]})
        self.assertNotIn("BiasPosition", kwargs)
        self.assertFalse(log1["places_cache_hit"])
        self.assertEqual(log1["query_len"], len("Secret Home Street 42"))
        self.assertEqual(log1["result_count"], 2)
        self.assertNotIn("Secret", str(log1))
        self.assertNotIn("77.2265", str(log1))

        # Cache key must be hashed and never contain raw query text.
        key, = cache.items
        self.assertTrue(key.startswith("PLACE#"))
        self.assertNotIn("secret", key.lower())

        # Case-folded whitespace-collapsed variant hits cache without calling AWS.
        log2: dict = {}
        second = places.search_places(
            {"q": "secret   home street 42"},
            log2,
            cache=cache,
            bounds=service.BOUNDS,
            client=client,
        )
        self.assertEqual(second, first)
        self.assertTrue(log2["places_cache_hit"])
        self.assertEqual(client.search_text.call_count, 1)

        # Corrupt cache entry repairs cleanly.
        cache.write(key, [{"bad": True}], expires=int(time.time()) + 300)
        log3: dict = {}
        third = places.search_places(
            {"q": "secret home street 42"},
            log3,
            cache=cache,
            bounds=service.BOUNDS,
            client=client,
        )
        self.assertEqual(third, first)
        self.assertTrue(log3["places_cache_repair"])
        self.assertEqual(client.search_text.call_count, 2)

    def test_concurrent_cache_miss_coalesces(self):
        cache = Cache()
        client = MagicMock()
        def slow_search(**_kwargs):
            time.sleep(0.05)
            return _sample_aws_response()
        client.search_text.side_effect = slow_search
        gate = threading.Barrier(4)
        def run(_):
            gate.wait(timeout=5)
            log: dict = {}
            places.search_places({"q": "Khan Market"}, log, cache=cache, bounds=service.BOUNDS, client=client)
            return log["places_cache_hit"]
        with ThreadPoolExecutor(max_workers=4) as pool:
            hits = list(pool.map(run, range(4)))
        self.assertEqual(hits.count(False), 1)
        self.assertEqual(client.search_text.call_count, 1)

    def test_error_mapping_and_no_secret_leak(self):
        cases = [
            (FakeClientError("ThrottlingException"), 429, "rate_limited"),
            (FakeClientError("TooManyRequestsException"), 429, "rate_limited"),
            (FakeClientError("AccessDeniedException"), 503, "places_unavailable"),
            (FakeClientError("UnrecognizedClientException"), 503, "places_unavailable"),
            (FakeClientError("ValidationException"), 400, "query"),
            (FakeClientError("InternalServerException"), 502, "provider"),
            (FakeNoCredentialsError("private-cred-info"), 503, "places_unavailable"),
            (RuntimeError("private-network-detail"), 502, "provider"),
        ]
        for exc, status, code in cases:
            client = MagicMock()
            client.search_text.side_effect = exc
            log: dict = {}
            with self.assertRaises(Problem) as ctx:
                places.search_places({"q": "Lodhi Colony"}, log, bounds=service.BOUNDS, client=client)
            self.assertEqual(ctx.exception.status, status, exc)
            self.assertEqual(ctx.exception.code, code, exc)
            self.assertNotIn("private", str(ctx.exception))
            self.assertNotIn("Lodhi", str(log))

    def test_missing_boto3_and_unknown_service_return_503(self):
        import builtins
        real_import = builtins.__import__
        def deny_boto(name, *args, **kwargs):
            if name == "boto3":
                raise ImportError("No module named 'boto3'")
            return real_import(name, *args, **kwargs)
        with patch.dict(os.environ, {"PLACES_ENABLED": "true"}), \
                patch("builtins.__import__", side_effect=deny_boto):
            with self.assertRaises(Problem) as ctx:
                places.search_places({"q": "India Gate"}, {}, bounds=service.BOUNDS)
            self.assertEqual(ctx.exception.status, 503)

        fake_boto3 = MagicMock()
        fake_boto3.client.side_effect = FakeUnknownServiceError("geo-places")
        fake_config = MagicMock()
        with patch.dict(os.environ, {"PLACES_ENABLED": "true"}), \
                patch.dict("sys.modules", {"boto3": fake_boto3, "botocore.config": fake_config}):
            with self.assertRaises(Problem) as ctx:
                places.search_places({"q": "India Gate"}, {}, bounds=service.BOUNDS)
            self.assertEqual(ctx.exception.status, 503)

    def test_local_cache_place_capacity_preserves_routes(self):
        with tempfile.TemporaryDirectory(dir=service.FIXTURES.parents[1]) as tmp:
            cache = LocalCache(Path(tmp) / "places.sqlite")
            cache.MAX_PLACES = 2
            cache.write("ROUTE#keep", [{"r": 1}], expires=9999999999)
            for i in range(3):
                cache.write(f"PLACE#{i}", [], expires=9999999999)
            self.assertIsNone(cache.read("PLACE#0"))
            self.assertEqual(cache.read("PLACE#2"), [])
            self.assertEqual(cache.read("ROUTE#keep"), [{"r": 1}])


class PlacesHttpAndInfraTests(unittest.TestCase):
    def setUp(self):
        self.cache = Cache()
        mock = patch.object(service, "cache", self.cache)
        mock.start()
        self.addCleanup(mock.stop)

    def _call(self, query: dict, monitor=None):
        event = {
            "rawPath": "/v1/places",
            "requestContext": {"http": {"method": "GET"}},
            "headers": {"origin": "http://localhost:5173"},
            "queryStringParameters": query,
        }
        with patch("builtins.print") as printed:
            response = handler(event, monitor=monitor)
        log = json.loads(printed.call_args.args[0])
        return response, log, json.loads(response["body"])

    def test_http_handler_success_validation_throttle_and_privacy(self):
        client = MagicMock()
        client.search_text.return_value = _sample_aws_response()
        now = [0]
        monitor = Monitor(rate=1, burst=2, clock=lambda: now[0])
        with patch.object(places, "_create_client", return_value=client), \
                patch.dict(os.environ, {"PLACES_ENABLED": "true"}):
            ok, log, body = self._call({"q": "Private Lane 7"}, monitor=monitor)
            self.assertEqual(ok["statusCode"], 200)
            self.assertEqual(ok["headers"]["access-control-allow-origin"], "http://localhost:5173")
            self.assertNotIn("X-Route-Cache", ok["headers"])
            self.assertEqual(body["request_id"], log["request_id"])
            self.assertEqual(len(body["places"]), 2)
            self.assertEqual(log["operation"], "places")
            self.assertEqual(log["query_len"], len("Private Lane 7"))
            self.assertNotIn("Private", str(log))

            bad, bad_log, bad_body = self._call({"q": "x"}, monitor=monitor)
            self.assertEqual(bad["statusCode"], 400)
            self.assertEqual(bad_body["error"]["code"], "query")
            self.assertEqual(bad_log["operation"], "places")

            throttled, _, throttled_body = self._call({"q": "Khan Market"}, monitor=monitor)
            self.assertEqual(throttled["statusCode"], 429)
            self.assertEqual(throttled_body["error"]["code"], "rate_limited")
            self.assertEqual(throttled["headers"]["Retry-After"], "1")

    def test_runtime_boundary_and_openapi_include_places(self):
        root = service.FIXTURES.parents[1]
        policy_script = root / "infra" / "prepare_deployment_policies.py"
        spec = importlib.util.spec_from_file_location("prepare_deployment_policies", policy_script)
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        generated = mod.policies("123456789012", "ap-south-1")
        boundary = generated["BreathRouteRuntimeBoundary"]
        self.assertLessEqual(len(json.dumps(boundary, separators=(",", ":"))), 6144)
        self.assertIn(
            {
                "Effect": "Allow",
                "Action": ["geo-places:SearchText"],
                "Resource": "arn:aws:geo-places:ap-south-1::provider/default",
            },
            boundary["Statement"],
        )

        openapi = json.loads((root / "docs" / "openapi.json").read_text(encoding="utf-8"))
        self.assertIn("/v1/places", openapi["paths"])
        self.assertIn("places", openapi["components"]["schemas"]["Metrics"]["properties"]["latency"]["properties"])
        self.assertNotIn("description", openapi["paths"]["/v1/context"]["get"]["responses"]["429"])

        template = (root / "infra" / "template.yaml").read_text(encoding="utf-8")
        self.assertIn("geo-places:SearchText", template)
        self.assertIn("Path: /v1/places", template)
        self.assertIn("PLACE#*", template)
