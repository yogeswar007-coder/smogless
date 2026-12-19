import { describe, expect, it } from "vitest";
import type { CompareResponse, Route, RouteScore } from "../api/types";
import walk from "../fixtures/synthetic-compare-walk.json";
import { doseFormula, doseSeries, formatDose, formatSitting, niceTicks, qualityNote, sittingMinutes, whoMultiple } from "./exposure";

const data = walk as unknown as CompareResponse;

function score(over: Partial<RouteScore>): RouteScore {
  return {
    route_id: "r",
    dose_ug: 57.1,
    mean_pm25_ug_m3: 84.2,
    nearest_station_m: 588,
    max_nearest_station_m: 1583,
    quality: "adequate",
    notes: [],
    ...over,
  };
}

const route: Route = { route_id: "r", geometry: { type: "LineString", coordinates: [] }, distance_m: 2700, duration_s: 2034 };

describe("doseSeries", () => {
  it("has one value per departure time, in order", () => {
    const id = data.routes[0]!.route_id;
    const series = doseSeries(data, id);
    expect(series).toHaveLength(data.options.length);
    expect(series[0]).toBe(data.options[0]!.scores.find((s) => s.route_id === id)!.dose_ug);
  });

  it("is null for an unknown route", () => {
    expect(doseSeries(data, "nope").every((v) => v === null)).toBe(true);
  });
});

describe("formatDose", () => {
  it("rounds big doses and keeps one decimal on small ones", () => {
    expect(formatDose(160.6)).toBe("161 µg");
    expect(formatDose(4.26)).toBe("4.3 µg");
  });
});

describe("doseFormula", () => {
  it("returns the inputs when they reproduce the dose", () => {
    // 84.2 µg/m³ × 33.9 min × 20 L/min / 1000 = 57.1 µg
    const f = doseFormula(score({}), route, 20);
    expect(f).not.toBeNull();
    expect(f!.minutes).toBeCloseTo(33.9, 1);
  });

  it("refuses when the inputs don't add up to the backend's dose", () => {
    expect(doseFormula(score({ dose_ug: 80 }), route, 20)).toBeNull();
  });

  it("refuses when an input is missing", () => {
    expect(doseFormula(score({ mean_pm25_ug_m3: null }), route, 20)).toBeNull();
    expect(doseFormula(score({}), undefined, 20)).toBeNull();
  });

  it("matches every route in the synthetic fixture", () => {
    for (const s of data.options[0]!.scores) {
      const r = data.routes.find((x) => x.route_id === s.route_id);
      expect(doseFormula(s, r, data.assumptions.breathing_rate_l_min)).not.toBeNull();
    }
  });
});

describe("qualityNote", () => {
  it("explains extrapolation in plain words", () => {
    const q = qualityNote(score({ quality: "limited", notes: ["Query point is outside the surrounding station pattern; spatial extrapolation."] }));
    expect(q.label).toBe("Rough");
    expect(q.text).toMatch(/outside the ring of air stations/);
  });

  it("falls back to a general reason", () => {
    expect(qualityNote(score({ quality: "limited", notes: ["Something new upstream."] })).text).toBe(
      "There are few air stations near this route.",
    );
  });

  it("says good and no estimate plainly", () => {
    expect(qualityNote(score({})).label).toBe("Good");
    expect(qualityNote(score({ quality: "unavailable", dose_ug: null })).label).toBe("No estimate");
  });
});

describe("niceTicks", () => {
  it("covers the range with round steps", () => {
    const t = niceTicks(57.1, 65.9);
    expect(t[0]).toBeLessThanOrEqual(57.1);
    expect(t[t.length - 1]).toBeGreaterThanOrEqual(65.9);
    expect(t.length).toBeGreaterThanOrEqual(2);
    expect(t.length).toBeLessThanOrEqual(4);
    expect(t).toEqual([55, 60, 65, 70]);
  });

  it("gives a flat series some room", () => {
    const t = niceTicks(100, 100);
    expect(t[0]).toBeLessThan(100);
    expect(t[t.length - 1]).toBeGreaterThan(100);
  });
});

describe("plain-language comparisons", () => {
  it("turns a 24 min run at 50 L/min into 2½ hours sitting", () => {
    expect(formatSitting(sittingMinutes(24, 50))).toBe("2½ hours");
  });

  it("rounds a 78 min walk at 20 L/min to 3¼ hours", () => {
    expect(formatSitting(sittingMinutes(78, 20))).toBe("3¼ hours");
  });

  it("keeps short and one-hour values natural", () => {
    expect(formatSitting(42)).toBe("40 min");
    expect(formatSitting(61)).toBe("1 hour");
    expect(formatSitting(50)).toBe("50 min");
  });

  it("compares with the WHO daily guideline", () => {
    expect(whoMultiple(197)).toBe(13);
    expect(whoMultiple(40)).toBe(2.7);
    expect(whoMultiple(144)).toBe(10);
    expect(whoMultiple(12)).toBeNull();
  });
});
