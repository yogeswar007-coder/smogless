"""Tests for GET /v1/places/nearby: indoor places to exercise near a start (geo-places:SearchNearby)."""

from __future__ import annotations

import json
import os
import unittest
from unittest.mock import MagicMock, patch

from api import places, service
from api.adapters import Problem
from api.cache import Cache
from api.http import handler


def _item(pid, title, pos, *category_ids, primary=None):
    return {
        "PlaceId": pid,
        "Title": title,
        "Address": {"Label": f"{title}, New Delhi, Delhi 110001, India"},
        "Position": pos,
        "Categories": [{"Id": c, "Name": c, "Primary": c == primary} for c in category_ids],
    }


def _nearby_response() -> dict:
    return {
        "ResultItems": [
            _item("p-gym", "Anytime Fitness", [77.2301, 28.6101], "fitness-health_club", primary="fitness-health_club"),
            # Primary category is not indoor, but a secondary one is: kept, named by the indoor one.
            _item("p-club", "Delhi Gymkhana Squash", [77.2101, 28.6001], "restaurant", "squash_court", primary="restaurant"),
            # No indoor category at all: dropped.
            _item("p-cafe", "Cafe", [77.2201, 28.6101], "coffee_shop", primary="coffee_shop"),
            _item("p-gym", "Anytime Fitness", [77.2301, 28.6101], "fitness-health_club"),  # duplicate id
            {"PlaceId": "broken", "Title": "No position", "Categories": [{"Id": "badminton"}]},
        ]
    }


class NearbyPlaceTests(unittest.TestCase):
    def test_parse_keeps_indoor_places_with_plain_kinds(self):
        parsed = places.parse_search_nearby_response(_nearby_response())
        self.assertEqual([(p["name"], p["kind"]) for p in parsed], [("Anytime Fitness", "Gym"), ("Delhi Gymkhana Squash", "Squash")])
        self.assertEqual(parsed[0]["coord"], [77.2301, 28.6101])
        self.assertEqual(places.parse_search_nearby_response({}), [])

    def test_drops_businesses_that_are_not_places_to_exercise(self):
        """Real Delhi results Amazon Location tags as fitness clubs, seen on 20 Dec 2026."""
        pos = [77.22, 28.63]
        payload = {"ResultItems": [
            _item("a", "Belwal Spinning Mills Limited", pos, "fitness-health_club", "business_facility", primary="fitness-health_club"),
            _item("b", "Pandara Park Open Gym", pos, "fitness-health_club", primary="fitness-health_club"),
            _item("c", "Pandara Rd", pos, "fitness-health_club", "park-recreation_area", primary="fitness-health_club"),
            _item("d", "Neihpuii C 1 11 Pandara Park", pos, "fitness-health_club", primary="fitness-health_club"),
            _item("e", "Govind Properties", pos, "fitness-health_club", "real_estate_services", primary="fitness-health_club"),
            _item("f", "Muscle & Strength India", pos, "fitness-health_club", "specialty_store", primary="fitness-health_club"),
            _item("g", "Thai Orchid Spa", pos, "fitness-health_club", primary="fitness-health_club"),
            _item("h", "Tanwars Meditation House", pos, "fitness-health_club", primary="fitness-health_club"),
            _item("i", "Indulge", pos, "fitness-health_club", primary="fitness-health_club"),  # says nothing about exercise
            _item("j", "ANYTIME FITNESS", pos, "fitness-health_club", primary="fitness-health_club"),
            _item("k", "Iyengar Yoga Centre", pos, "fitness-health_club", primary="fitness-health_club"),
            _item("l", "Badminton Court Namrata", pos, "badminton", primary="badminton"),
            _item("m", "Indian Tennis Academy", pos, "indoor_sports", primary="indoor_sports"),
            _item("n", "The Fitness Center", pos, "fitness-health_club", "specialty_store", "sporting_instruction_and_camps",
                  primary="fitness-health_club"),
        ]}
        parsed = places.parse_search_nearby_response(payload, max_results=20)
        self.assertEqual(
            [(p["name"], p["kind"]) for p in parsed],
            [("ANYTIME FITNESS", "Gym"), ("Iyengar Yoga Centre", "Yoga studio"), ("Badminton Court Namrata", "Badminton"),
             ("Indian Tennis Academy", "Indoor sports"), ("The Fitness Center", "Gym")],
        )

    def test_request_rounds_point_filters_categories_and_caches_privately(self):
        cache = Cache()
        client = MagicMock()
        client.search_nearby.return_value = _nearby_response()
        log1: dict = {}
        first = places.nearby_places({"lon": "77.229512", "lat": "28.612934"}, log1, cache=cache,
                                     bounds=service.BOUNDS, client=client)
        self.assertEqual(len(first["places"]), 2)
        kwargs = client.search_nearby.call_args.kwargs
        self.assertEqual(kwargs["QueryPosition"], [77.23, 28.613])
        self.assertEqual(kwargs["QueryRadius"], 3000)
        self.assertEqual(set(kwargs["Filter"]["IncludeCategories"]), set(places.INDOOR_KINDS))
        self.assertLessEqual(len(kwargs["Filter"]["IncludeCategories"]), 10)  # API limit
        self.assertNotIn("AdditionalFeatures", kwargs)  # stays in the free Core tier
        self.assertFalse(log1["places_cache_hit"])
        self.assertNotIn("77.2", json.dumps(log1))
        self.assertNotIn("Fitness", json.dumps(log1))
        key, = cache.items
        self.assertTrue(key.startswith("PLACE#"))
        self.assertNotIn("77.23", key)

        # A start ~50 m away shares the cached answer.
        log2: dict = {}
        second = places.nearby_places({"lon": "77.2297", "lat": "28.6131"}, log2, cache=cache,
                                      bounds=service.BOUNDS, client=client)
        self.assertEqual(second, first)
        self.assertTrue(log2["places_cache_hit"])
        self.assertEqual(client.search_nearby.call_count, 1)

    def test_point_outside_area_is_rejected_without_echo(self):
        client = MagicMock()
        with self.assertRaises(Problem) as caught:
            places.nearby_places({"lon": "72.8777", "lat": "19.0760"}, {}, bounds=service.BOUNDS, client=client)
        self.assertEqual((caught.exception.status, caught.exception.code), (400, "coordinates"))
        self.assertNotIn("72.87", str(caught.exception))
        client.search_nearby.assert_not_called()

    def test_provider_errors_map_like_search(self):
        class ClientError(Exception):
            def __init__(self, code):
                super().__init__("private-aws-detail")
                self.response = {"Error": {"Code": code}}

        for code, expected in (("ThrottlingException", (429, "rate_limited")),
                               ("AccessDeniedException", (503, "places_unavailable"))):
            client = MagicMock()
            client.search_nearby.side_effect = ClientError(code)
            with self.assertRaises(Problem) as caught:
                places.nearby_places({"lon": "77.2", "lat": "28.6"}, {}, bounds=service.BOUNDS, client=client)
            self.assertEqual((caught.exception.status, caught.exception.code), expected)
            self.assertNotIn("private-aws-detail", str(caught.exception))

    def test_http_route_and_privacy(self):
        client = MagicMock()
        client.search_nearby.return_value = _nearby_response()
        event = {
            "rawPath": "/v1/places/nearby",
            "requestContext": {"http": {"method": "GET"}},
            "headers": {"origin": "http://localhost:5173"},
            "queryStringParameters": {"lon": "77.2295", "lat": "28.6129"},
        }
        with patch.object(places, "_create_client", return_value=client), \
                patch.dict(os.environ, {"PLACES_ENABLED": "true"}), \
                patch("builtins.print") as printed:
            response = handler(event)
        log = json.loads(printed.call_args.args[0])
        body = json.loads(response["body"])
        self.assertEqual(response["statusCode"], 200)
        self.assertEqual(log["operation"], "places_nearby")
        self.assertEqual(body["places"][0]["kind"], "Gym")
        self.assertNotIn("77.2", json.dumps(log))

    def test_template_policy_and_openapi_include_nearby(self):
        root = service.FIXTURES.parents[1]
        template = (root / "infra" / "template.yaml").read_text(encoding="utf-8")
        self.assertIn("geo-places:SearchNearby", template)
        self.assertIn("Path: /v1/places/nearby", template)
        self.assertIn("geo-places:SearchNearby", (root / "infra" / "prepare_deployment_policies.py").read_text())
        openapi = json.loads((root / "docs" / "openapi.json").read_text(encoding="utf-8"))
        self.assertIn("/v1/places/nearby", openapi["paths"])


if __name__ == "__main__":
    unittest.main()
