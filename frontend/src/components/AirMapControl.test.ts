import { expect, it } from "vitest";
import { airFeatures } from "./AirMapControl";
import type { AirMap } from "../api/types";

it("scales supported grid cells with the forecast and omits missing estimates", () => {
  const data: AirMap = { anchor_utc: "2026-12-20T00:00:00Z", cells: [
    { bounds: [77.2, 28.6, 77.21, 28.61], pm25_ug_m3: 100, quality: "limited" },
    { bounds: [77.21, 28.6, 77.22, 28.61], pm25_ug_m3: null, quality: "unavailable" },
  ], hours: [{ time_utc: "2026-12-20T01:00:00Z", factor: 1.5 }, { time_utc: "2026-12-20T02:00:00Z", factor: null }] };
  expect(airFeatures(data, 0).features.map((f) => f.properties)).toEqual([{ pm25: 150, quality: "limited" }]);
  expect(airFeatures(data, 1).features).toEqual([]);
});
