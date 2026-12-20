"""Unit and M3/M1 integration tests for backend/routing/provider.py."""

from __future__ import annotations

import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

from air.assumptions import MODEL_VERSION, mode_assumptions
from api import adapters, service
from api.cache import Cache
from api.http import handler
from routing.provider import (
    DEFAULT_ATTRIBUTION,
    ROUND_TRIP_POINTS,
    FixtureRouteProvider,
    ORS_BASE_URL,
    build_route_provenance,
    fetch_ors_round_trip_payload,
    get_candidate_routes,
    get_round_trip_candidates,
    parse_ors_geojson,
    round_trip_seeds_for,
)
from routing.rank import recommend_best_departure


def _sample_ors_payload(*, include_oversized: bool = False, waytype_key: str = "waytypes") -> dict:
    # Explicitly synthetic ORS-shaped GeoJSON fixtures for offline testing (not real routes).
    # r1: shorter/faster southern line closer to a high-PM2.5 synthetic station (77.22, 28.61).
    # r2: slightly longer northern detour closer to a cleaner synthetic station (77.22, 28.625).
    features = [
        {
            "type": "Feature",
            "geometry": {
                "type": "LineString",
                "coordinates": [
                    [77.210, 28.610, 210.0],
                    [77.220, 28.610, 211.0],
                    [77.230, 28.610, 212.0],
                ],
            },
            "properties": {
                "summary": {"distance": 1950.0, "duration": 1400.0},
                "segments": [
                    {
                        "steps": [
                            {"way_points": [0, 1], "duration": 700.0},
                            {"way_points": [1, 2], "duration": 700.0},
                        ]
                    }
                ],
                "extras": {waytype_key: {"values": [[0, 2, 1]]}},
            },
        },
        {
            "type": "Feature",
            "geometry": {
                "type": "LineString",
                "coordinates": [
                    [77.210, 28.610],
                    [77.210, 28.622],
                    [77.230, 28.622],
                    [77.230, 28.610],
                ],
            },
            "properties": {
                "summary": {"distance": 2400.0, "duration": 1650.0},
                "segments": [
                    {
                        "steps": [
                            {"way_points": [0, 1], "duration": 550.0},
                            {"way_points": [1, 2], "duration": 600.0},
                            {"way_points": [2, 3], "duration": 500.0},
                        ]
                    }
                ],
                "extras": {waytype_key: {"values": [[0, 1, 7], [1, 2, 7], [2, 3, 3]]}},
            },
        },
    ]
    if include_oversized:
        features.append(
            {
                "type": "Feature",
                "geometry": {"type": "LineString", "coordinates": [[77.210, 28.610], [77.260, 28.660]]},
                "properties": {"summary": {"distance": 10_800.0, "duration": 7500.0}},
            }
        )
    return {"type": "FeatureCollection", "features": features}


class _FakeResponse:
    def __init__(self, payload: dict):
        self._raw = json.dumps(payload).encode("utf-8")

    def read(self) -> bytes:
        return self._raw

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class RoutingProviderTests(unittest.TestCase):
    def test_ors_request_uses_heigit_host_auth_alternatives_and_waytype(self):
        captured = {}

        def fake_urlopen(req, timeout=0):
            captured["url"] = req.full_url
            captured["method"] = req.get_method()
            captured["auth"] = req.get_header("Authorization")
            captured["body"] = json.loads(req.data.decode("utf-8"))
            captured["timeout"] = timeout
            return _FakeResponse(_sample_ors_payload())

        with patch.dict(os.environ, {"ORS_API_KEY": "test-ors-secret"}), patch(
            "routing.provider.urlopen", side_effect=fake_urlopen
        ):
            routes = get_candidate_routes([77.21, 28.61], [77.23, 28.61], "run")

        self.assertTrue(captured["url"].startswith("https://api.heigit.org/"))
        self.assertNotIn("api.openrouteservice.org", ORS_BASE_URL)
        self.assertEqual(captured["url"], f"{ORS_BASE_URL}/foot-walking/geojson")
        self.assertEqual(captured["method"], "POST")
        self.assertEqual(captured["auth"], "test-ors-secret")
        self.assertEqual(captured["body"]["extra_info"], ["waytype"])
        self.assertEqual(captured["body"]["alternative_routes"]["target_count"], 3)
        self.assertEqual(len(routes), 2)
        self.assertTrue(all(len(xy) == 2 for xy in routes[0]["geometry"]["coordinates"]))
        # Run mode uses walking geometry with illustrative 8 km/h pace, not raw walk duration.
        self.assertAlmostEqual(routes[0]["duration_s"], 1950.0 / (8.0 * 1000.0 / 3600.0), places=5)

    def test_parse_ors_filters_oversized_alternatives_and_handles_waytype_fallback(self):
        routes = parse_ors_geojson(
            _sample_ors_payload(include_oversized=True, waytype_key="waytype"), "walk", "foot-walking"
        )
        self.assertEqual(len(routes), 2)
        self.assertEqual(routes[0]["segments"][0]["road_class"], "major")
        self.assertEqual(routes[1]["segments"][0]["road_class"], "path")

        # When ALL routes exceed 10 km, retain the shortest so M3 raises 422 "distance".
        only_long = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "geometry": {"type": "LineString", "coordinates": [[77.21, 28.61], [77.26, 28.66]]},
                    "properties": {"summary": {"distance": 11_000.0, "duration": 7800.0}},
                }
            ],
        }
        kept = parse_ors_geojson(only_long, "walk", "foot-walking")
        self.assertEqual(len(kept), 1)
        self.assertEqual(kept[0]["distance_m"], 11_000.0)
        self.assertEqual(parse_ors_geojson({"type": "FeatureCollection", "features": []}, "walk", "foot-walking"), [])

    def test_missing_key_no_route_and_quota_error_behavior(self):
        env_clean = {k: v for k, v in os.environ.items() if k != "ORS_API_KEY"}
        with patch.dict(os.environ, env_clean, clear=True):
            with self.assertRaises(RuntimeError):
                get_candidate_routes([77.21, 28.61], [77.23, 28.61], "walk")

        def no_route_err(req, timeout=0):
            raise HTTPError(
                req.full_url,
                404,
                "Not Found",
                {},
                io.BytesIO(json.dumps({"error": {"code": 2009, "message": "Route could not be found."}}).encode()),
            )

        with patch.dict(os.environ, {"ORS_API_KEY": "test-ors-secret"}), patch(
            "routing.provider.urlopen", side_effect=no_route_err
        ):
            self.assertEqual(get_candidate_routes([77.21, 28.61], [77.23, 28.61], "walk"), [])

        def quota_err(req, timeout=0):
            raise HTTPError(req.full_url, 429, "Too Many Requests", {}, io.BytesIO(b"{}"))

        with patch.dict(os.environ, {"ORS_API_KEY": "test-ors-secret"}), patch(
            "routing.provider.urlopen", side_effect=quota_err
        ):
            with self.assertRaises(HTTPError) as ctx:
                get_candidate_routes([77.21, 28.61], [77.23, 28.61], "walk")
            self.assertEqual(ctx.exception.code, 429)

    def test_fixture_provider_loads_wrapped_and_raw_geojson(self):
        with tempfile.TemporaryDirectory() as tmp:
            wrapped_path = Path(tmp) / "wrapped.json"
            wrapped_path.write_text(
                json.dumps(
                    {
                        "provider": "OpenRouteService",
                        "profile": "foot-walking",
                        "retrieved_at_utc": "2026-12-19T07:00:00Z",
                        "attribution": DEFAULT_ATTRIBUTION,
                        "response": _sample_ors_payload(),
                    }
                ),
                encoding="utf-8",
            )
            prov = FixtureRouteProvider(wrapped_path)
            routes = prov.get_candidate_routes([77.21, 28.61], [77.23, 28.61], "walk")
            self.assertEqual(len(routes), 2)
            self.assertEqual(prov.metadata["profile"], "foot-walking")

            raw_path = Path(tmp) / "raw.json"
            raw_path.write_text(json.dumps(_sample_ors_payload()), encoding="utf-8")
            raw_prov = FixtureRouteProvider(raw_path, profile="cycling-regular")
            cycle_routes = raw_prov.get_candidate_routes([77.21, 28.61], [77.23, 28.61], "cycle")
            self.assertEqual(len(cycle_routes), 2)
            self.assertEqual(cycle_routes[0]["duration_s"], 1400.0)

        meta = build_route_provenance("foot-walking", retrieved_at_utc="2026-12-19T07:00:00Z")
        self.assertEqual(meta["attribution"], DEFAULT_ATTRIBUTION)

    def test_end_to_end_m3_handler_with_real_routing_and_air_scorer(self):
        # Synthetic snapshot & mocked ORS HTTP payload only; exercises real M3 + M2 + M1 code paths.
        fixture = json.loads((service.FIXTURES / "synthetic.json").read_text())
        snapshot = dict(
            fixture["snapshot"],
            data_mode="live",
            model_version=MODEL_VERSION,
            assumptions=mode_assumptions(),
            sources=["Synthetic integration test inputs"],
            stations=[
                {"station_id": "s1", "name": "South Test", "lon": 77.22, "lat": 28.610, "pm25_ug_m3": 300.0,
                 "observed_at_utc": fixture["snapshot"]["anchor_utc"]},
                {"station_id": "s2", "name": "North Test", "lon": 77.22, "lat": 28.622, "pm25_ug_m3": 50.0,
                 "observed_at_utc": fixture["snapshot"]["anchor_utc"]},
                {"station_id": "s3", "name": "West Test", "lon": 77.205, "lat": 28.616, "pm25_ug_m3": 120.0,
                 "observed_at_utc": fixture["snapshot"]["anchor_utc"]},
                {"station_id": "s4", "name": "East Test", "lon": 77.235, "lat": 28.616, "pm25_ug_m3": 120.0,
                 "observed_at_utc": fixture["snapshot"]["anchor_utc"]},
            ],
        )
        cache = Cache()
        timestamp = service.utc(snapshot["fetched_at_utc"]).timestamp()
        query = {"start": [77.21, 28.61], "end": [77.23, 28.61], "mode": "run",
                 "date_local": "2026-12-18", "data_mode": "live"}
        event = {"requestContext": {"http": {"method": "POST"}}, "rawPath": "/v1/compare",
                 "body": json.dumps(query)}

        with patch.dict(os.environ, {"ORS_API_KEY": "test-ors-secret"}), patch(
            "api.service.time.time", return_value=timestamp
        ), patch.object(service, "cache", cache), patch(
            "routing.provider.urlopen", return_value=_FakeResponse(_sample_ors_payload())
        ) as mock_http:
            cache.publish(snapshot, service.validate_snapshot(snapshot, "live"))
            first = handler(event)
            second = handler(event)

        self.assertEqual(first["statusCode"], 200)
        self.assertEqual(second["statusCode"], 200)
        self.assertEqual(first["headers"]["X-Route-Cache"], "MISS")
        self.assertEqual(second["headers"]["X-Route-Cache"], "HIT")
        # Candidate routes fetched once across all 8 departures and repeated request.
        self.assertEqual(mock_http.call_count, 1)

        body = json.loads(first["body"])
        self.assertEqual(len(body["routes"]), 2)
        self.assertEqual(len(body["options"]), 8)
        # Client receives geometry once and no internal segments.
        self.assertTrue(all("segments" not in r for r in body["routes"]))

        # Verify fastest route differs from lowest-estimated-dose route on this synthetic fixture.
        opt0 = body["options"][0]
        self.assertFalse(opt0["incomplete"])
        self.assertNotEqual(opt0["fastest_route_id"], opt0["lowest_dose_route_id"])
        self.assertGreater(opt0["detour_s"], 0)
        self.assertGreater(opt0["reduction_pct"], 0)

        # Verify M3 maps ORS 429 through real adapters.candidates() to HTTP 429 "quota".
        quota_event = {"requestContext": {"http": {"method": "POST"}}, "rawPath": "/v1/compare",
                       "body": json.dumps(dict(query, mode="walk"))}

        def quota_err(req, timeout=0):
            raise HTTPError(req.full_url, 429, "Too Many Requests", {}, io.BytesIO(b"{}"))

        with patch.dict(os.environ, {"ORS_API_KEY": "test-ors-secret"}), patch(
            "api.service.time.time", return_value=timestamp
        ), patch.object(service, "cache", cache), patch("routing.provider.urlopen", side_effect=quota_err):
            quota_resp = handler(quota_event)
        self.assertEqual(quota_resp["statusCode"], 429)
        self.assertEqual(json.loads(quota_resp["body"])["error"]["code"], "quota")

        # Verify M3 maps ORS no-route (2009) to HTTP 422 "no_routes".
        noroute_event = {"requestContext": {"http": {"method": "POST"}}, "rawPath": "/v1/compare",
                         "body": json.dumps(dict(query, mode="cycle"))}

        def noroute_err(req, timeout=0):
            raise HTTPError(
                req.full_url,
                404,
                "Not Found",
                {},
                io.BytesIO(json.dumps({"error": {"code": 2009, "message": "No route."}}).encode()),
            )

        with patch.dict(os.environ, {"ORS_API_KEY": "test-ors-secret"}), patch(
            "api.service.time.time", return_value=timestamp
        ), patch.object(service, "cache", cache), patch("routing.provider.urlopen", side_effect=noroute_err):
            noroute_resp = handler(noroute_event)
        self.assertEqual(noroute_resp["statusCode"], 422)
        self.assertEqual(json.loads(noroute_resp["body"])["error"]["code"], "no_routes")

    def _sample_loop_payload(self, coords: list[list[float]], distance_m: float, duration_s: float) -> dict:
        return {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "geometry": {"type": "LineString", "coordinates": coords},
                    "properties": {
                        "summary": {"distance": distance_m, "duration": duration_s},
                        "extras": {"waytype": {"values": [[0, len(coords) - 1, 7]]}},
                    },
                }
            ],
        }

    def test_ors_round_trip_request_shape_and_validation(self):
        captured = {}
        south_loop = [
            [77.2295, 28.6129],
            [77.2295, 28.6000],
            [77.2400, 28.6000],
            [77.2400, 28.6129],
            [77.2295, 28.6129],
        ]

        def fake_urlopen(req, timeout=0):
            captured["url"] = req.full_url
            captured["body"] = json.loads(req.data.decode("utf-8"))
            return _FakeResponse(self._sample_loop_payload(south_loop, 5400.0, 3800.0))

        with patch.dict(os.environ, {"ORS_API_KEY": "test-ors-secret"}), patch(
            "routing.provider.urlopen", side_effect=fake_urlopen
        ):
            fetch_ors_round_trip_payload([77.2295, 28.6129], "foot-walking", 5000.0, seed=17)

        self.assertEqual(captured["url"], f"{ORS_BASE_URL}/foot-walking/geojson")
        self.assertEqual(captured["body"]["coordinates"], [[77.2295, 28.6129]])
        self.assertEqual(captured["body"]["extra_info"], ["waytype"])
        self.assertNotIn("alternative_routes", captured["body"])
        self.assertEqual(
            captured["body"]["options"]["round_trip"],
            {"length": 5000.0, "points": ROUND_TRIP_POINTS, "seed": 17},
        )

        with patch.dict(os.environ, {"ORS_API_KEY": "test-ors-secret"}):
            with self.assertRaises(ValueError):
                fetch_ors_round_trip_payload([77.2295, 28.6129], "foot-walking", 500.0, seed=1)
            with self.assertRaises(ValueError):
                fetch_ors_round_trip_payload([77.2295, 28.6129], "foot-walking", 12000.0, seed=1)
            with self.assertRaises(ValueError):
                fetch_ors_round_trip_payload([77.2295, 28.6129], "foot-walking", 5000.0, seed=-1)
            with self.assertRaises(ValueError):
                fetch_ors_round_trip_payload([77.2295, 28.6129], "foot-walking", 5000.0, seed=1, points=1)

    def test_get_round_trip_candidates_dedups_caps_and_propagates_errors(self):
        loop_a = [[77.22, 28.61], [77.22, 28.62], [77.23, 28.62], [77.23, 28.61], [77.22, 28.61]]
        loop_a_rev = list(reversed(loop_a))
        loop_b = [[77.22, 28.61], [77.21, 28.61], [77.21, 28.60], [77.22, 28.60], [77.22, 28.61]]
        loop_huge = [[77.22, 28.61], [77.26, 28.61], [77.26, 28.65], [77.22, 28.65], [77.22, 28.61]]

        by_seed = {
            1: self._sample_loop_payload(loop_a, 5200.0, 3700.0),
            2: self._sample_loop_payload(loop_a_rev, 5300.0, 3800.0),  # reversed duplicate of seed 1
            3: self._sample_loop_payload(loop_b, 5600.0, 4000.0),
            4: self._sample_loop_payload(loop_huge, 12500.0, 9000.0),  # exceeds 10 km cap
        }

        def fake_fetch(start, profile, length_m, *, seed, **kwargs):
            return by_seed[seed]

        with patch("routing.provider.fetch_ors_round_trip_payload", side_effect=fake_fetch):
            routes = get_round_trip_candidates([77.22, 28.61], "run", 5000.0, seeds=(1, 2, 3, 4))

        self.assertEqual(len(routes), 2)
        self.assertEqual([r["distance_m"] for r in routes], [5200.0, 5600.0])

        # All oversized -> keep shortest so M3 raises truthful 422 "distance".
        with patch(
            "routing.provider.fetch_ors_round_trip_payload",
            return_value=self._sample_loop_payload(loop_huge, 11800.0, 8400.0),
        ):
            oversized = get_round_trip_candidates([77.22, 28.61], "run", 9000.0, seeds=(1, 2))
        self.assertEqual(len(oversized), 1)
        self.assertEqual(oversized[0]["distance_m"], 11800.0)

        # Oversized initial pass retries once with a scaled-down length and returns loops <= 10 km.
        seen_lengths = []

        def overshoot_then_fit(start, profile, length_m, *, seed, **kwargs):
            seen_lengths.append(length_m)
            if length_m >= 7000.0:
                return self._sample_loop_payload(loop_huge, 11400.0, 8200.0)
            return self._sample_loop_payload(loop_b, 8100.0, 5800.0)

        with patch("routing.provider.fetch_ors_round_trip_payload", side_effect=overshoot_then_fit):
            retried = get_round_trip_candidates([77.22, 28.61], "run", 7000.0, seeds=(1, 2))
        self.assertEqual(len(retried), 1)
        self.assertEqual(retried[0]["distance_m"], 8100.0)
        self.assertTrue(any(length < 6000.0 for length in seen_lengths))

        # Partial no-route succeeds; all no-route returns []; 429 always propagates.
        def partial_no_route(start, profile, length_m, *, seed, **kwargs):
            if seed == 1:
                raise HTTPError(
                    "https://api.heigit.org/x", 404, "Not Found", {},
                    io.BytesIO(json.dumps({"error": {"code": 2009, "message": "No route."}}).encode()),
                )
            return self._sample_loop_payload(loop_b, 5100.0, 3600.0)

        with patch("routing.provider.fetch_ors_round_trip_payload", side_effect=partial_no_route):
            routes = get_round_trip_candidates([77.22, 28.61], "run", 5000.0, seeds=(1, 2))
        self.assertEqual(len(routes), 1)

        def all_no_route(start, profile, length_m, *, seed, **kwargs):
            raise HTTPError(
                "https://api.heigit.org/x", 404, "Not Found", {},
                io.BytesIO(json.dumps({"error": {"code": 2009, "message": "No route."}}).encode()),
            )

        with patch("routing.provider.fetch_ors_round_trip_payload", side_effect=all_no_route):
            self.assertEqual(get_round_trip_candidates([77.22, 28.61], "run", 5000.0, seeds=(1, 2)), [])

        def one_quota(start, profile, length_m, *, seed, **kwargs):
            if seed == 2:
                raise HTTPError("https://api.heigit.org/x", 429, "Quota", {}, io.BytesIO(b"{}"))
            return self._sample_loop_payload(loop_b, 5100.0, 3600.0)

        with patch("routing.provider.fetch_ors_round_trip_payload", side_effect=one_quota):
            with self.assertRaises(HTTPError) as ctx:
                get_round_trip_candidates([77.22, 28.61], "run", 5000.0, seeds=(1, 2))
            self.assertEqual(ctx.exception.code, 429)

    def test_end_to_end_loop_handler_scores_and_caches(self):
        fixture = json.loads((service.FIXTURES / "synthetic.json").read_text())
        snapshot = dict(
            fixture["snapshot"],
            data_mode="live",
            model_version=MODEL_VERSION,
            assumptions=mode_assumptions(),
            sources=["Synthetic integration test inputs"],
            stations=[
                {"station_id": "s1", "name": "North Dirty", "lon": 77.2295, "lat": 28.625, "pm25_ug_m3": 320.0,
                 "observed_at_utc": fixture["snapshot"]["anchor_utc"]},
                {"station_id": "s2", "name": "South Clean", "lon": 77.2295, "lat": 28.600, "pm25_ug_m3": 60.0,
                 "observed_at_utc": fixture["snapshot"]["anchor_utc"]},
                {"station_id": "s3", "name": "West Mid", "lon": 77.210, "lat": 28.612, "pm25_ug_m3": 140.0,
                 "observed_at_utc": fixture["snapshot"]["anchor_utc"]},
                {"station_id": "s4", "name": "East Mid", "lon": 77.248, "lat": 28.612, "pm25_ug_m3": 140.0,
                 "observed_at_utc": fixture["snapshot"]["anchor_utc"]},
            ],
        )
        north_dirty = [[77.2295, 28.6129], [77.223, 28.625], [77.236, 28.625], [77.2295, 28.6129]]
        south_clean = [[77.2295, 28.6129], [77.222, 28.600], [77.237, 28.600], [77.2295, 28.6129]]
        by_seed = {
            1: self._sample_loop_payload(north_dirty, 5100.0, 3600.0),
            17: self._sample_loop_payload(south_clean, 5300.0, 3750.0),
            42: self._sample_loop_payload(south_clean, 5300.0, 3750.0),
        }
        cache = Cache()
        timestamp = service.utc(snapshot["fetched_at_utc"]).timestamp()
        query = {"start": [77.2295, 28.6129], "trip_type": "loop", "target_distance_m": 5000,
                 "mode": "run", "date_local": "2026-12-18", "data_mode": "live", "include_arrival_plans": True}
        event = {"requestContext": {"http": {"method": "POST"}}, "rawPath": "/v1/compare",
                 "body": json.dumps(query)}
        event_3k = {"requestContext": {"http": {"method": "POST"}}, "rawPath": "/v1/compare",
                    "body": json.dumps(dict(query, target_distance_m=3000))}

        def fake_fetch(start, profile, length_m, *, seed, **kwargs):
            return by_seed[seed]

        with patch("api.service.time.time", return_value=timestamp), patch.object(
            service, "cache", cache
        ), patch("routing.provider.fetch_ors_round_trip_payload", side_effect=fake_fetch) as mock_fetch:
            cache.publish(snapshot, service.validate_snapshot(snapshot, "live"))
            first = handler(event)
            second = handler(event)
            third = handler(event_3k)

        self.assertEqual(first["statusCode"], 200)
        self.assertEqual(second["statusCode"], 200)
        self.assertEqual(third["statusCode"], 200)
        self.assertEqual(first["headers"]["X-Route-Cache"], "MISS")
        self.assertEqual(second["headers"]["X-Route-Cache"], "HIT")
        self.assertEqual(third["headers"]["X-Route-Cache"], "MISS")
        self.assertEqual(mock_fetch.call_count, 6)  # 3 seeds for 5k, 0 on HIT, 3 seeds for 3k

        body = json.loads(first["body"])
        self.assertEqual(body["trip_type"], "loop")
        self.assertEqual(body["target_distance_m"], 5000.0)
        self.assertEqual(len(body["routes"]), 2)
        self.assertEqual(len(body["options"]), 8)
        self.assertTrue(len(body["arrival_plans"]) > 0)
        opt0 = body["options"][0]
        self.assertNotEqual(opt0["fastest_route_id"], opt0["lowest_dose_route_id"])
        self.assertGreater(opt0["reduction_pct"], 0)
        self.assertGreater(opt0["detour_s"], 0)
        self.assertIsNotNone(body["optimized_departure"]["recommended"])

    def test_loop_seed_derivation_and_best_departure_optimizer(self):
        self.assertEqual(round_trip_seeds_for(None), (1, 17, 42))
        self.assertEqual(round_trip_seeds_for(250), (250, 267, 292))
        with self.assertRaises(ValueError):
            round_trip_seeds_for(-1)
        with self.assertRaises(ValueError):
            round_trip_seeds_for(True)  # type: ignore[arg-type]
        with self.assertRaises(ValueError):
            round_trip_seeds_for(1_000_001)

        seen_seeds = []
        sample = [[77.22, 28.61], [77.22, 28.62], [77.23, 28.62], [77.22, 28.61]]

        def fake_fetch(start, profile, length_m, *, seed, **kwargs):
            seen_seeds.append(seed)
            return self._sample_loop_payload(sample, 3200.0, 2200.0)

        with patch("routing.provider.fetch_ors_round_trip_payload", side_effect=fake_fetch):
            get_round_trip_candidates([77.22, 28.61], "run", 3000.0, loop_seed=500)
        self.assertEqual(sorted(seen_seeds), [500, 517, 542])

        routes = [
            {"route_id": "a", "distance_m": 3100.0, "duration_s": 1400.0},
            {"route_id": "b", "distance_m": 3300.0, "duration_s": 1500.0},
        ]
        options = [
            {
                "departure_utc": "2026-12-18T00:30:00Z",
                "scores": [
                    {"route_id": "a", "dose_ug": 200.0, "mean_pm25_ug_m3": 170.0, "quality": "limited"},
                    {"route_id": "b", "dose_ug": 220.0, "mean_pm25_ug_m3": 175.0, "quality": "limited"},
                ],
            },
            {
                "departure_utc": "2026-12-18T01:00:00Z",
                "scores": [
                    {"route_id": "a", "dose_ug": None, "mean_pm25_ug_m3": None, "quality": "unavailable"},
                    {"route_id": "b", "dose_ug": 160.0, "mean_pm25_ug_m3": 128.0, "quality": "adequate"},
                ],
            },
        ]
        opt = recommend_best_departure(routes, options)
        self.assertEqual(opt["recommended"]["route_id"], "b")
        self.assertEqual(opt["recommended"]["departure_utc"], "2026-12-18T01:00:00Z")
        self.assertEqual(opt["earliest_best"]["route_id"], "a")
        self.assertEqual(opt["reduction_vs_earliest_pct"], 20.0)
        self.assertFalse(opt["similar_to_earliest"])
        self.assertIsNone(opt["reason"])

        no_scores = recommend_best_departure(
            routes,
            [{"departure_utc": "2026-12-18T00:30:00Z", "scores": [{"route_id": "a", "dose_ug": None, "quality": "unavailable"}]}],
        )
        self.assertIsNone(no_scores["recommended"])
        self.assertEqual(no_scores["reason"], "no_scores")
