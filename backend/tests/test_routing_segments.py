"""Unit tests for backend/routing/segments.py."""

from __future__ import annotations

import math
import os
import unittest
from unittest.mock import patch

from air.exposure import validated_segments
from routing.segments import (
    DEFAULT_RUN_SPEED_KMH,
    WAYTYPE_TO_ROAD_CLASS,
    build_route,
    deduplicate_routes,
    haversine_m,
    map_waytype_values,
    stable_route_id,
    validate_route,
)


class RoutingSegmentsTests(unittest.TestCase):
    def test_haversine_known_short_segment_and_axis_order(self):
        # 0.001 deg of latitude at Delhi (~28.61 N) is ~111.195 m (R = 6,371,000 m).
        dist_ns = haversine_m(77.21, 28.610, 77.21, 28.611)
        expected_ns = 6_371_000.0 * math.radians(0.001)
        self.assertAlmostEqual(dist_ns, expected_ns, places=6)
        self.assertAlmostEqual(dist_ns, 111.195, places=2)

        # 0.001 deg of longitude at 28.61 N is shorter by cos(28.61 deg) (~97.62 m).
        dist_ew = haversine_m(77.210, 28.61, 77.211, 28.61)
        self.assertLess(dist_ew, dist_ns)
        self.assertAlmostEqual(dist_ew, expected_ns * math.cos(math.radians(28.61)), places=2)

    def test_waytype_mapping_and_unknown_fallbacks(self):
        mapped = map_waytype_values(
            6,
            [
                [0, 1, 1],  # state road -> major
                [1, 2, 2],  # road -> road
                [2, 3, 3],  # street -> street
                [3, 4, 7],  # footway -> path
                [4, 5, 8],  # steps -> unknown
                [5, 6, 99],  # unmapped -> unknown
            ],
        )
        self.assertEqual(mapped, ["major", "road", "street", "path", "unknown", "unknown"])
        self.assertEqual(WAYTYPE_TO_ROAD_CLASS[6], "path")
        self.assertEqual(WAYTYPE_TO_ROAD_CLASS[4], "path")
        self.assertEqual(map_waytype_values(3, None), ["unknown", "unknown", "unknown"])
        # Out-of-range, truncated, or malformed entries fall back to "unknown" for the whole route.
        self.assertEqual(map_waytype_values(2, [[-1, 1, 1], [0, 5, 1], [1, 1, 1], [0, "bad"]]), ["unknown", "unknown"])
        # Truncated waytype array (real ORS alternative-route quirk: covers 0..2 when route has 4 edges).
        self.assertEqual(map_waytype_values(4, [[0, 2, 7]]), ["unknown", "unknown", "unknown", "unknown"])

    def test_waytype_applied_before_subdivision_and_duplicate_vertex(self):
        # Coords: ~300 m edge (idx 0->1), duplicate zero-length vertex (1->2), ~150 m edge (2->3).
        coords = [
            [77.210, 28.610, 210.0],  # 3D coordinate should normalize to 2D
            [77.210, 28.6127, 211.0],
            [77.210, 28.6127, 211.0],  # zero-length duplicate vertex
            [77.2115, 28.6127, 212.0],
        ]
        dist_m = (
            haversine_m(coords[0][0], coords[0][1], coords[1][0], coords[1][1])
            + haversine_m(coords[2][0], coords[2][1], coords[3][0], coords[3][1])
        )
        waytypes = [[0, 1, 1], [1, 2, 2], [2, 3, 7]]
        route = build_route(coords, dist_m, 360.0, "walk", "foot-walking", waytype_values=waytypes)

        # Elevation z is stripped from normalized GeoJSON.
        self.assertTrue(all(len(xy) == 2 for xy in route["geometry"]["coordinates"]))
        # Original 300 m edge becomes >=3 subdivided "major" segments; duplicate skipped; 150 m edge becomes >=2 "path".
        classes = [s["road_class"] for s in route["segments"]]
        self.assertIn("major", classes)
        self.assertIn("path", classes)
        self.assertNotIn("road", classes)
        self.assertTrue(all(s["length_m"] <= 100.0 + 1e-6 for s in route["segments"]))
        self.assertTrue(all(s["duration_s"] > 0 and s["length_m"] > 0 for s in route["segments"]))
        self.assertAlmostEqual(sum(s["length_m"] for s in route["segments"]), route["distance_m"], places=6)
        self.assertAlmostEqual(sum(s["duration_s"] for s in route["segments"]), route["duration_s"], places=6)
        # Passes M1's exact validator directly.
        validated_segments(route)

    def test_step_duration_allocation_and_proportional_fallback(self):
        coords = [[77.210, 28.610], [77.210, 28.611], [77.210, 28.612]]
        total_m = haversine_m(77.210, 28.610, 77.210, 28.612)
        raw_segments = [
            {
                "steps": [
                    {"way_points": [0, 1], "duration": 20.0},
                    {"way_points": [1, 2], "duration": 80.0},
                    {"way_points": [2, 2], "duration": 0.0},  # arrival marker
                ]
            }
        ]
        route_steps = build_route(
            coords, total_m, 200.0, "walk", "foot-walking", raw_segments=raw_segments, max_segment_length_m=500.0
        )
        # Reconciled to 200 s preserving 1:4 ratio (40 s and 160 s).
        self.assertAlmostEqual(route_steps["segments"][0]["duration_s"], 40.0, places=6)
        self.assertAlmostEqual(route_steps["segments"][1]["duration_s"], 160.0, places=6)

        # Incomplete step durations (zero on positive edge) fall back to proportional by length (100 s / 100 s).
        incomplete_steps = [{"steps": [{"way_points": [0, 1], "duration": 20.0}, {"way_points": [1, 2], "duration": 0.0}]}]
        route_fallback = build_route(
            coords, total_m, 200.0, "walk", "foot-walking", raw_segments=incomplete_steps, max_segment_length_m=500.0
        )
        self.assertAlmostEqual(route_fallback["segments"][0]["duration_s"], 100.0, places=6)
        self.assertAlmostEqual(route_fallback["segments"][1]["duration_s"], 100.0, places=6)

    def test_run_mode_uses_configurable_pace_and_preserves_geometry(self):
        coords = [[77.210, 28.610], [77.220, 28.610]]
        walk = build_route(coords, 1000.0, 720.0, "walk", "foot-walking")
        run_default = build_route(coords, 1000.0, 720.0, "run", "foot-walking")
        self.assertEqual(walk["route_id"], run_default["route_id"])
        self.assertEqual(walk["geometry"], run_default["geometry"])
        self.assertAlmostEqual(walk["duration_s"], 720.0, places=6)
        expected_run_s = 1000.0 / (DEFAULT_RUN_SPEED_KMH * 1000.0 / 3600.0)
        self.assertAlmostEqual(run_default["duration_s"], expected_run_s, places=6)
        self.assertEqual(run_default["run_speed_km_h"], DEFAULT_RUN_SPEED_KMH)
        self.assertNotIn("run_speed_km_h", walk)

        with patch.dict(os.environ, {"RUN_SPEED_KMH": "10.0"}):
            run_env = build_route(coords, 1000.0, 720.0, "run", "foot-walking")
        self.assertAlmostEqual(run_env["duration_s"], 360.0, places=6)
        self.assertEqual(run_env["run_speed_km_h"], 10.0)

        cycle = build_route(coords, 1000.0, 240.0, "cycle", "cycling-regular")
        self.assertNotEqual(cycle["route_id"], walk["route_id"])
        self.assertAlmostEqual(cycle["duration_s"], 240.0, places=6)

    def test_stable_route_id_and_deduplication(self):
        coords_a = [[77.210, 28.610], [77.215, 28.610], [77.220, 28.610]]
        # Nearly identical parallel shift (~5 m north).
        coords_near_dup = [[77.210, 28.610045], [77.215, 28.610045], [77.220, 28.610045]]
        # Distinct parallel detour (~150 m north).
        coords_alt = [[77.210, 28.610], [77.210, 28.6114], [77.220, 28.6114], [77.220, 28.610]]

        self.assertEqual(stable_route_id(coords_a, "foot-walking"), stable_route_id(coords_a, "foot-walking"))
        self.assertNotEqual(stable_route_id(coords_a, "foot-walking"), stable_route_id(coords_a, "cycling-regular"))

        r_fast = build_route(coords_a, 1000.0, 700.0, "walk", "foot-walking")
        r_dup_exact = dict(r_fast)
        r_dup_near = build_route(coords_near_dup, 1005.0, 750.0, "walk", "foot-walking")
        r_alt = build_route(coords_alt, 1300.0, 900.0, "walk", "foot-walking")

        deduped = deduplicate_routes([r_alt, r_dup_near, r_dup_exact, r_fast])
        self.assertEqual([r["route_id"] for r in deduped], [r_fast["route_id"], r_alt["route_id"]])

    def test_dedup_keeps_longer_detour_sharing_short_prefix(self):
        coords_short = [[77.210, 28.610], [77.212, 28.610]]
        coords_long = [[77.210, 28.610], [77.212, 28.610], [77.216, 28.613], [77.212, 28.610]]
        r_short = build_route(coords_short, 200.0, 150.0, "walk", "foot-walking")
        r_long = build_route(coords_long, 1200.0, 900.0, "walk", "foot-walking")
        deduped = deduplicate_routes([r_short, r_long])
        self.assertEqual(len(deduped), 2)

    def test_validation_rejects_bad_geometry_and_oversized_route(self):
        with self.assertRaises(ValueError):
            build_route([[77.21, 28.61]], 100.0, 60.0, "walk", "foot-walking")
        with self.assertRaises(ValueError):
            build_route([[200.0, 28.61], [77.22, 28.62]], 100.0, 60.0, "walk", "foot-walking")
        with self.assertRaises(ValueError):
            build_route([[True, 28.61], [77.22, 28.62]], 100.0, 60.0, "walk", "foot-walking")
        with self.assertRaises(ValueError):
            build_route([[77.21, 28.61], [77.22, 28.62]], 100.0, 0.0, "walk", "foot-walking")

        too_long = build_route([[77.21, 28.61], [77.26, 28.66]], 10_500.0, 7000.0, "walk", "foot-walking")
        with self.assertRaises(ValueError):
            validate_route(too_long, enforce_distance_cap=True)
