import { describe, expect, it } from "vitest";
import { distinctPlaces, matchingLandmarks, pinLabel, placeLabel } from "./places";
import type { Place } from "../api/types";

// Real shapes returned by GET /v1/places?q=Khan Market on 20 Dec 2026.
const KHAN: Place[] = [
  {
    id: "a",
    name: "Khan Market, Khan Market, Lodhi Estate, Delhi 110003, India",
    address: "Khan Market, Khan Market, Lodhi Estate, Delhi 110003, India",
    coord: [77.22657, 28.60043],
  },
  {
    id: "b",
    name: "Khan Market-New Delhi",
    address: "Khan Market-New Delhi, Subramaniam Bharti Road, Khan Market, Lodhi Estate, Delhi 110003, India",
    coord: [77.22714, 28.60005],
  },
  {
    id: "c",
    name: "Khan Market",
    address: "Khan Market, Khan Market Road, Khan Market, Lodhi Estate, Delhi 110003, India",
    coord: [77.22681, 28.60028],
  },
  {
    id: "d",
    name: "Khan Market",
    address: "Khan Market, Khan Market Road, Khan Market, Lodhi Estate, Delhi 110003, India",
    coord: [77.22692, 28.60018],
  },
];

describe("placeLabel", () => {
  it("uses the first part of a full-address name and drops repeats and the country", () => {
    expect(placeLabel(KHAN[0]!)).toEqual({ title: "Khan Market", detail: "Lodhi Estate, Delhi 110003" });
  });

  it("keeps the street and locality, at most three parts", () => {
    expect(placeLabel(KHAN[1]!)).toEqual({
      title: "Khan Market-New Delhi",
      detail: "Subramaniam Bharti Road, Khan Market, Lodhi Estate",
    });
  });

  it("handles a name that is not in the address", () => {
    expect(placeLabel({ name: "Hauz Khas Village", address: "Hauz Khas, Delhi, India" })).toEqual({
      title: "Hauz Khas Village",
      detail: "Hauz Khas, Delhi",
    });
  });
});

describe("distinctPlaces", () => {
  it("drops results that would read the same", () => {
    expect(distinctPlaces(KHAN).map((p) => p.id)).toEqual(["a", "b", "c"]);
  });
});

describe("matchingLandmarks", () => {
  const landmarks = [
    { id: "india-gate", name: "India Gate", coord: [77.2295, 28.6129] as [number, number] },
    { id: "khan-market", name: "Khan Market", coord: [77.2273, 28.6003] as [number, number] },
  ];

  it("matches anywhere in the name, ignoring case", () => {
    expect(matchingLandmarks("market", landmarks).map((l) => l.id)).toEqual(["khan-market"]);
  });

  it("returns every preset place when nothing is typed", () => {
    expect(matchingLandmarks("  ", landmarks)).toHaveLength(2);
  });
});

describe("pinLabel", () => {
  it("gives a street and locality for a dropped pin", () => {
    const address = "Khan Market Road, Lodhi Estate, Delhi 110003, India";
    expect(pinLabel({ name: address, address })).toBe("Khan Market Road, Lodhi Estate");
  });

  it("skips a bare house number (real answer for a pin at India Gate)", () => {
    const address = "Delhi High Court, 5, India Gate, New Delhi 110001, India";
    expect(pinLabel({ name: address, address })).toBe("Delhi High Court, India Gate");
  });
});
