import { describe, expect, it } from "vitest";
import type { Landmark } from "../api/types";
import { BUNDLED_DEMO_LINK, googleMapsDirectionsUrl, isBundledDemo, parseTripLink, resolvePlace, tripLinkSearch } from "./tripLink";

const LANDMARKS: Landmark[] = [{ id: "india-gate", name: "India Gate", coord: [77.2295, 28.6129] }];

describe("parseTripLink", () => {
  it("reads landmark ids, coordinates, mode and time", () => {
    const link = parseTripLink("?start=india-gate&end=77.23,28.62&mode=run&at=07:30");
    expect(link.start).toEqual({ landmarkId: "india-gate" });
    expect(link.end).toEqual({ coord: [77.23, 28.62] });
    expect(link.mode).toBe("run");
    expect(link.at).toBe("07:30");
  });
  it("ignores values it can't trust instead of guessing", () => {
    const link = parseTripLink("?start=abc,def&end=<script>&mode=fly&at=7.30&data=fake");
    expect(link).toMatchObject({ start: null, end: null, mode: null, at: null, data: null });
  });
  it("passes the data mode and scenario through", () => {
    expect(parseTripLink("?data=live&scenario=partial")).toMatchObject({ data: "live", scenario: "partial" });
  });
  it("reads valid loop target distances and ignores invalid ones", () => {
    expect(parseTripLink("?start=india-gate&loop=5000&mode=run&at=07:30")).toMatchObject({
      start: { landmarkId: "india-gate" },
      end: null,
      loop: 5000,
      mode: "run",
      at: "07:30",
    });
    expect(parseTripLink("?start=india-gate&loop=500").loop).toBeNull();
    expect(parseTripLink("?start=india-gate&loop=25000").loop).toBeNull();
    expect(parseTripLink("?start=india-gate&loop=abc").loop).toBeNull();
    expect(parseTripLink("?start=india-gate&loop=3000&mystery=1&seed=4200&mode=run")).toMatchObject({
      start: { landmarkId: "india-gate" },
      loop: 3000,
      mystery: true,
      seed: 4200,
      mode: "run",
    });
    expect(parseTripLink("?start=india-gate&mystery=1&seed=4200")).toMatchObject({ mystery: false, seed: null });
  });
});

describe("bundled demonstration", () => {
  it("explicitly selects synthetic mode and a bundled trip", () => {
    expect(isBundledDemo(BUNDLED_DEMO_LINK)).toBe(true);
    expect(parseTripLink(BUNDLED_DEMO_LINK)).toMatchObject({ data: "synthetic", mode: "run", start: { landmarkId: "india-gate" }, end: { landmarkId: "lodhi-garden" } });
    expect(isBundledDemo("?data=live&bundled=1")).toBe(false);
    expect(isBundledDemo("?data=synthetic")).toBe(false);
  });
});

describe("resolvePlace", () => {
  it("finds landmarks and returns null for unknown ids", () => {
    expect(resolvePlace({ landmarkId: "india-gate" }, LANDMARKS)).toEqual({ coord: [77.2295, 28.6129], landmarkId: "india-gate" });
    expect(resolvePlace({ landmarkId: "nowhere" }, LANDMARKS)).toBeNull();
  });
});

describe("tripLinkSearch", () => {
  it("writes a readable link and keeps other parameters", () => {
    const search = tripLinkSearch("?fixture=different", {
      start: { coord: [77.2295, 28.6129], landmarkId: "india-gate" },
      end: { coord: [77.23, 28.62], landmarkId: null },
      mode: "run",
      at: "07:30",
    });
    expect(search).toBe("?fixture=different&start=india-gate&end=77.23000,28.62000&mode=run&at=07:30");
  });
  it("round-trips through parseTripLink", () => {
    const search = tripLinkSearch("", { start: { coord: [77.21, 28.61], landmarkId: null }, end: null, mode: "walk", at: null });
    expect(parseTripLink(search)).toMatchObject({ start: { coord: [77.21, 28.61] }, end: null, mode: "walk" });
  });
  it("keeps a school walk's start time in the link, and drops it with the trip", () => {
    const trip = { start: { coord: [77.21, 28.61] as [number, number], landmarkId: null }, end: null, mode: "walk" as const, at: null };
    const search = tripLinkSearch("", { ...trip, school: "07:45" });
    expect(search).toBe("?start=77.21000,28.61000&mode=walk&school=07:45");
    expect(parseTripLink(search).school).toBe("07:45");
    expect(tripLinkSearch(search, { ...trip, school: null })).toBe("?start=77.21000,28.61000&mode=walk");
    expect(tripLinkSearch(search, { ...trip, start: null, school: "07:45" })).toBe("");
    expect(parseTripLink("?school=8am").school).toBeNull();
  });
  it("clears the trip from the link when it is cleared", () => {
    expect(tripLinkSearch("?start=a&end=b&mode=run&at=06:00", { start: null, end: null, mode: "run", at: null })).toBe("");
  });
  it("writes and clears loop links cleanly", () => {
    const loopSearch = tripLinkSearch("?end=lodhi-garden", {
      start: { coord: [77.2295, 28.6129], landmarkId: "india-gate" },
      end: null,
      tripType: "loop",
      targetDistanceM: 5000,
      mode: "run",
      at: "06:30",
    });
    expect(loopSearch).toBe("?start=india-gate&loop=5000&mode=run&at=06:30");
    expect(parseTripLink(loopSearch)).toMatchObject({ start: { landmarkId: "india-gate" }, loop: 5000, mode: "run", at: "06:30" });
    expect(
      tripLinkSearch(loopSearch, {
        start: { coord: [77.2295, 28.6129], landmarkId: "india-gate" },
        end: { coord: [77.2197, 28.5918], landmarkId: "lodhi-garden" },
        tripType: "point_to_point",
        mode: "run",
        at: null,
      }),
    ).toBe("?start=india-gate&mode=run&end=lodhi-garden");
    const mysterySearch = tripLinkSearch("?end=lodhi-garden", {
      start: { coord: [77.2295, 28.6129], landmarkId: "india-gate" },
      end: null,
      tripType: "mystery",
      targetDistanceM: 3000,
      loopSeed: 777,
      mode: "run",
      at: "09:30",
    });
    expect(mysterySearch).toBe("?start=india-gate&loop=3000&mystery=1&seed=777&mode=run&at=09:30");
    expect(parseTripLink(mysterySearch)).toMatchObject({ loop: 3000, mystery: true, seed: 777, at: "09:30" });
    expect(
      tripLinkSearch(mysterySearch, {
        start: { coord: [77.2295, 28.6129], landmarkId: "india-gate" },
        end: null,
        tripType: "loop",
        targetDistanceM: 5000,
        mode: "run",
        at: null,
      }),
    ).toBe("?start=india-gate&loop=5000&mode=run");
  });
});

describe("googleMapsDirectionsUrl", () => {
  // A straight line north, 4 equal legs: the stops land on its inner points.
  const line: [number, number][] = [
    [77.2, 28.6],
    [77.2, 28.601],
    [77.2, 28.602],
    [77.2, 28.603],
    [77.2, 28.604],
  ];

  it("goes from our start to our end on foot, through three points along the route", () => {
    const url = new URL(googleMapsDirectionsUrl(line, "run")!);
    expect(url.origin + url.pathname).toBe("https://www.google.com/maps/dir/");
    expect(url.searchParams.get("api")).toBe("1");
    expect(url.searchParams.get("origin")).toBe("28.60000,77.20000");
    expect(url.searchParams.get("destination")).toBe("28.60400,77.20000");
    expect(url.searchParams.get("travelmode")).toBe("walking");
    expect(url.searchParams.get("waypoints")).toBe("28.60100,77.20000|28.60200,77.20000|28.60300,77.20000");
  });

  it("skips stops for a two-point line and refuses a single point", () => {
    expect(new URL(googleMapsDirectionsUrl([line[0]!, line[4]!], "walk")!).searchParams.has("waypoints")).toBe(false);
    expect(googleMapsDirectionsUrl([line[0]!], "walk")).toBeNull();
  });
});
