"""Tests for GET /v1/places/reverse: the address of a dropped pin (geo-places:ReverseGeocode)."""

from __future__ import annotations

import json
import os
import unittest
from unittest.mock import MagicMock, patch

from api import places, service
from api.adapters import Problem
from api.cache import Cache
from api.http import handler


def _reverse_response() -> dict:
    return {
        "ResultItems": [
            {
                "PlaceId": "aq.street-1",
                "Title": "Khan Market Road, Lodhi Estate, Delhi 110003, India",
                "Address": {"Label": "Khan Market Road, Lodhi Estate, Delhi 110003, India"},
                "Position": [77.22681, 28.60028],
            }
        ]
    }


class ReversePlaceTests(unittest.TestCase):
    def test_point_validation_never_echoes_input(self):
        bbox = places.search_bounds(service.BOUNDS)
        for query in ({}, {"lon": "x", "lat": "28.6"}, {"lon": "nan", "lat": "28.6"}, {"lon": "inf", "lat": "28.6"}):
            with self.assertRaises(Problem) as caught:
                places.validate_point(query, bbox)
            self.assertEqual((caught.exception.status, caught.exception.code), (400, "coordinates"))
        with self.assertRaises(Problem) as far:
            places.validate_point({"lon": "72.8777", "lat": "19.0760"}, bbox)  # Mumbai
        self.assertNotIn("72.87", str(far.exception))
        self.assertEqual(places.validate_point({"lon": "77.227345", "lat": "28.600312"}, bbox), (77.2273, 28.6003))

    def test_reverse_uses_rounded_point_hashed_cache_and_private_logs(self):
        cache = Cache()
        client = MagicMock()
        client.reverse_geocode.return_value = _reverse_response()
        log1: dict = {}
        first = places.reverse_place({"lon": "77.227345", "lat": "28.600312"}, log1, cache=cache,
                                     bounds=service.BOUNDS, client=client)
        self.assertEqual(first["place"]["name"], "Khan Market Road, Lodhi Estate, Delhi 110003, India")
        self.assertEqual(client.reverse_geocode.call_args.kwargs, {"QueryPosition": [77.2273, 28.6003], "MaxResults": 1})
        self.assertFalse(log1["places_cache_hit"])
        self.assertEqual(log1["result_count"], 1)
        self.assertNotIn("77.22", str(log1))
        self.assertNotIn("Khan", str(log1))
        key, = cache.items
        self.assertTrue(key.startswith("PLACE#"))
        self.assertNotIn("77.2273", key)

        # A pin a few metres away rounds to the same point and is answered from the cache.
        log2: dict = {}
        second = places.reverse_place({"lon": "77.22731", "lat": "28.60034"}, log2, cache=cache,
                                      bounds=service.BOUNDS, client=client)
        self.assertEqual(second, first)
        self.assertTrue(log2["places_cache_hit"])
        self.assertEqual(client.reverse_geocode.call_count, 1)

    def test_no_result_returns_null(self):
        client = MagicMock()
        client.reverse_geocode.return_value = {"ResultItems": []}
        log: dict = {}
        result = places.reverse_place({"lon": "77.2", "lat": "28.6"}, log, bounds=service.BOUNDS, client=client)
        self.assertEqual(result, {"place": None})
        self.assertEqual(log["result_count"], 0)

    def test_provider_errors_map_like_search(self):
        class ClientError(Exception):
            def __init__(self, code):
                super().__init__("private-aws-detail")
                self.response = {"Error": {"Code": code}}

        for code, expected in (("ThrottlingException", (429, "rate_limited")),
                               ("AccessDeniedException", (503, "places_unavailable"))):
            client = MagicMock()
            client.reverse_geocode.side_effect = ClientError(code)
            with self.assertRaises(Problem) as caught:
                places.reverse_place({"lon": "77.2", "lat": "28.6"}, {}, bounds=service.BOUNDS, client=client)
            self.assertEqual((caught.exception.status, caught.exception.code), expected)
            self.assertNotIn("private-aws-detail", str(caught.exception))

    def test_http_route_and_privacy(self):
        client = MagicMock()
        client.reverse_geocode.return_value = _reverse_response()
        event = {
            "rawPath": "/v1/places/reverse",
            "requestContext": {"http": {"method": "GET"}},
            "headers": {"origin": "http://localhost:5173"},
            "queryStringParameters": {"lon": "77.2268", "lat": "28.6002"},
        }
        with patch.object(places, "_create_client", return_value=client), \
                patch.dict(os.environ, {"PLACES_ENABLED": "true"}), \
                patch("builtins.print") as printed:
            response = handler(event)
        log = json.loads(printed.call_args.args[0])
        body = json.loads(response["body"])
        self.assertEqual(response["statusCode"], 200)
        self.assertEqual(log["operation"], "places_reverse")
        self.assertEqual(body["place"]["coord"], [77.22681, 28.60028])
        self.assertNotIn("77.22", json.dumps(log))

    def test_template_policy_and_openapi_include_reverse(self):
        root = service.FIXTURES.parents[1]
        template = (root / "infra" / "template.yaml").read_text(encoding="utf-8")
        self.assertIn("geo-places:ReverseGeocode", template)
        self.assertIn("Path: /v1/places/reverse", template)
        self.assertIn("geo-places:ReverseGeocode", (root / "infra" / "prepare_deployment_policies.py").read_text())
        openapi = json.loads((root / "docs" / "openapi.json").read_text(encoding="utf-8"))
        self.assertIn("/v1/places/reverse", openapi["paths"])


if __name__ == "__main__":
    unittest.main()
