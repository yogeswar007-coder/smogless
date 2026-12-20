import { describe, expect, it } from "vitest";
import type { CompareResponse } from "../api/types";
import { indoorTripSummary } from "./indoorTrip";
import walk from "../fixtures/synthetic-compare-walk.json";

const data = walk as unknown as CompareResponse;

describe("indoorTripSummary", () => {
  it("uses the less smoggy path at the chosen departure, with its distance, time and dose", () => {
    const option = data.options[3]!;
    const s = indoorTripSummary(data, 3)!;
    expect(s.routeId).toBe(option.lowest_dose_route_id ?? option.fastest_route_id);
    const route = data.routes.find((r) => r.route_id === s.routeId)!;
    expect(s.distanceM).toBe(route.distance_m);
    expect(s.durationS).toBe(route.duration_s);
    expect(s.doseUg).toBe(option.scores.find((x) => x.route_id === s.routeId)!.dose_ug);
    expect(s.coords.length).toBeGreaterThan(1);
  });
  it("is null when there is no route, and clamps an out-of-range departure", () => {
    expect(indoorTripSummary({ ...data, routes: [] }, 0)).toBeNull();
    expect(indoorTripSummary(data, 99)).toEqual(indoorTripSummary(data, data.options.length - 1));
  });
});
