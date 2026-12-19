import { describe, expect, it } from "vitest";
import { daylightAt, sunriseBetween } from "./sun";

// Central Delhi (pilot zone).
const LAT = 28.61;
const LON = 77.21;

describe("sun", () => {
  it("finds Delhi sunrise on 18 Dec 2026 at about 07:08 IST", () => {
    // Published tables give 07:08-07:09 IST for New Delhi in mid-December.
    const rise = sunriseBetween(new Date("2026-12-18T00:00:00Z"), new Date("2026-12-18T04:00:00Z"), LAT, LON);
    expect(rise).not.toBeNull();
    const istMinutes = (rise!.getUTCHours() * 60 + rise!.getUTCMinutes() + 330) % 1440;
    expect(Math.abs(istMinutes - (7 * 60 + 8))).toBeLessThanOrEqual(3);
  });

  it("calls 06:00 IST night, 06:45 twilight and 07:30 day in December", () => {
    expect(daylightAt(new Date("2026-12-18T00:30:00Z"), LAT, LON)).toBe("night");
    expect(daylightAt(new Date("2026-12-18T01:15:00Z"), LAT, LON)).toBe("twilight");
    expect(daylightAt(new Date("2026-12-18T02:00:00Z"), LAT, LON)).toBe("day");
  });

  it("returns null when the sun doesn't rise in the window", () => {
    expect(sunriseBetween(new Date("2026-12-18T05:00:00Z"), new Date("2026-12-18T06:00:00Z"), LAT, LON)).toBeNull();
  });
});
